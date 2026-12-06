// Assemble the desktop renderer and start the initial route.
import { $t, $tm, localizeStatic, currentLocale, intlLocale } from "../client/i18n.mjs";
import { createTaskLanes } from "./task-lanes.mjs";
import { runtimeLabel } from "../client/runtime-providers.mjs";
import { workflowConnections } from "/client/workflow-description.mjs";
import { createWorkflowEditor } from "./workflow-editor.mjs";
import { createAutomationUI } from "./automations.mjs";
import { disposeManualGraphs, disposeWorkflowGraphs, fitManualGraph, fitWorkflowGraph, formatWorkflowGraph, resetWorkflowGraph, zoomWorkflowGraph, zoomManualGraph } from "./manual-graphs.mjs";
import { insertComposerLineBreak, createCommunicationUI, formatCommunicationContent } from "./communication.js";
import { applyPreferences, NAVIGATION, normalizePreferences, PREFERENCES_KEY, readPreferences, savePreferences } from "./preferences.mjs";
import { createSettingsUI } from "./settings.mjs";
import { createMarketplaceUI, createMcpMarketplaceUI, createEmployeeMultiSelect, extensionAvatarColor } from "./marketplace.mjs";
import { paginate, paginationMarkup } from "./pagination.mjs";
import { createFloatingList, closeFloatingList, closeFloatingLists } from "./floating-list.mjs";
import { autoRetryLabel, EVENT_KIND_LABEL as KIND_LABEL, STATUS_TEXT as statusText, TASK_ATTENTION_STATUSES, classifyEvent, formatExactTime as exactTime, formatRelativeTime as timeAgo, mentionables,
  partyName, providerLabel, taskActionLabel, taskMatchesFilter, taskNeedsAttention, workflowDisplay, workspaceAgents } from "/client/console-projections.mjs";
import { routeFromLocation, state, consolePages, consolePage, workspaceView, runOfTask, session } from "./app/state.mjs";
import { loadVendor, $, toast, $$, esc, statusTone, statusShape, pill, roleColor, initialsOf, workspaceSummary, acceptanceCriteriaMarkup, renderTitleCount, setTitleCount, actionMenu,
  renderListPager } from "./app/components.mjs";
import { laneRecovery, acceptanceReview } from "./app/recovery.mjs";
import { api } from "./app/api.mjs";
import { openModal, closeModal, modalAllowsLightDismiss, confirmDialog, clearInvalidField, setInvalid, clearInvalid } from "./app/dialogs.mjs";
import { workflowDiagramCanvas, mountWorkflowDiagram, renderManual } from "./app/manual.mjs";
import { runtimeAuditText, renderChatStream } from "./app/console-stream.mjs";
import { consoleContentCache, observeConsoleContent, promptSnapshotCache, onMarkdownReady } from "./app/console-content.mjs";
import { releaseMediaPreview, showSnapshotMedia, rememberDirectoryReading, loadWorkingDirectory, downloadWorkingFile, loadWorkingFile, renderWorkingChanges, loadWorkingChanges,
  loadWorkingDiff } from "./app/files.mjs";
import { createWorkspaceDetails } from "./app/workspace-details.mjs";
import { createCollaboration } from "./app/collaboration.mjs";
import { createWorkspace } from "./app/workspace.mjs";
import { createLiveEvents } from "./app/live-events.mjs";
import { createTaskActions } from "./app/task-actions.mjs";

const lanes = createTaskLanes({
  api, esc: value => esc(value ?? ''), loadVendor, onAction: (...args) => handleLaneAction(...args), canRecover: laneRecovery,
  isCurrent: id => state.currentView === 'workspace' && state.selectedRunId === id && workspaceView(id).tab === 'collaboration' && workspaceView(id).collabView === 'lanes',
});

let bootstrapPromise;
let bootstrapView;
let refreshRequest = 0;
let catalogPromise;

const directoryResources={tasks:['tasks','tasks'],agents:['agents','agents'],teams:['teams','teams'],roles:['roles','roles'],workflows:['workflow-templates','workflowTemplates']};
let directoryRequest=0, directoryTimer;
async function refreshDirectory({ paint = false } = {}) {
  const view=state.currentView, resource=directoryResources[view]; if(!resource)return;
  const key=view==='tasks'&&state.taskArchiveView?'archive':view;
  const requestedPage=state.listPages[key]||1;
  const query=new URLSearchParams({page:String(requestedPage)});
  if(view==='tasks') {if(!state.taskArchiveView){query.set('page','1');query.set('pageSize','100');}query.set('search',state.taskSearch.name);query.set('status',state.taskSearch.status);query.set('workflow',state.taskSearch.workflow);query.set('archived',String(state.taskArchiveView));}
  else query.set('search',$(`#${view}-search`)?.value||'');
  if(view==='agents')query.set('role',$('#agents-role-filter')?.value||'');
  const request=++directoryRequest;
  state.directoryStatus ||= {};
  const status=state.directoryStatus[key]={loading:true,error:null};
  if(paint)render();
  try {
  let result=await api(`/api/${resource[0]}?${query}`);
  if (view === 'tasks' && !state.taskArchiveView) {
    // The existing endpoint accepts one exact status. Read bounded pages before
    // applying composite client views, so counts and pagination never omit matches.
    const candidates = [...result.tasks];
    while (result.page < result.totalPages) {
      if (request !== directoryRequest || view !== state.currentView) return;
      query.set('page', String(result.page + 1));
      result = await api(`/api/tasks?${query}`);
      candidates.push(...result.tasks);
    }
    if (request !== directoryRequest || view !== state.currentView) return;
    state.taskCandidates = candidates;
    const page = paginate(candidates.filter(task => taskMatchesChip(task.status, state.taskChip || 'all')).sort((left,right) => taskGroupOrder(left.status) - taskGroupOrder(right.status)), requestedPage);
    result = { ...page, tasks: page.items };
  }
  if(request!==directoryRequest||view!==state.currentView)return;
  const items=result[resource[1]];
  state.directoryPages ||= {};state.directoryPages[key]={...result,items};state.listPages[key]=result.page;
  // References stay lightweight; full edit data belongs only to the current page.
  state[resource[1]]=items;
  if(view==='tasks')state.runs=items.flatMap(task=>task.runs||[]);
  } catch(error) {
    if(request===directoryRequest && view===state.currentView)status.error=error.message;
    throw error;
  } finally {
    if(request===directoryRequest && view===state.currentView){status.loading=false;if(paint)render();}
  }
}
function queryDirectorySoon() {++directoryRequest;clearTimeout(directoryTimer);directoryTimer=setTimeout(()=>refreshDirectory({paint:true}).catch(error=>toast(error.message,true)),180);}
async function loadCatalogReferences() {
  if(!catalogPromise){const pending=api('/api/catalog-references');catalogPromise=pending;void pending.finally(()=>{if(catalogPromise===pending)catalogPromise=null;}).catch(()=>{});}
  const result=await catalogPromise;
  state.catalogReferences=result;
  // Reference responses must not replace a directory's already loaded full objects.
  for(const [key,items] of Object.entries(result)) if(Array.isArray(items) && directoryResources[state.currentView]?.[1]!==key)state[key]=items;
  return result;
}
async function refresh({ quiet = false } = {}) {
  const request=++refreshRequest, currentView=state.currentView;
  try {
    const view = ['settings','marketplace','mcp-marketplace','manual'].includes(state.currentView) ? 'connection' : 'shell';
    if (!bootstrapPromise || bootstrapView !== view) {
      bootstrapView = view;
      const pending = api(`/api/bootstrap?view=${view}`);
      bootstrapPromise = pending;
      void pending.finally(() => { if (bootstrapPromise === pending) bootstrapPromise = null; }).catch(() => {});
    }
    const result = await bootstrapPromise;
    if(request!==refreshRequest || currentView!==state.currentView)return false;
    try {
      const previous = localStorage.getItem("baton.installation");
      if (result.installationId && previous && previous !== result.installationId) { localStorage.removeItem(PREFERENCES_KEY); session.presentationPreferences = readPreferences(); applyPreferences(document, session.presentationPreferences); }
      if (result.installationId) localStorage.setItem("baton.installation", result.installationId);
    } catch { /* Storage may be unavailable in this container. */ }
    Object.assign(state, result);
    if (view === 'shell') { state.navigationNotifications = result; state.businessReady = true; }
    if (state.businessReady) connectEvents(currentView === 'workspace' ? state.selectedRunId : null);
    const directory=refreshDirectory({paint:true});
    if(['tasks','agents','roles','communication','automations','overview'].includes(currentView))void loadCatalogReferences().then(()=>{
      if(request!==refreshRequest || currentView!==state.currentView)return;
      render();if(currentView==='automations')automationUI.refreshCatalog();
    }).catch(error=>{if(request===refreshRequest && !quiet)toast($t("关联资料读取失败：{0}", [error.message]),true);});
    await directory;
    if(request!==refreshRequest || currentView!==state.currentView)return false;
    if(state.currentView==='inbox')await refreshInbox();
    if(state.currentView==='overview')Object.assign(state,await api('/api/overview'));
    render();
    return true;
  } catch (error) {
    if(request!==refreshRequest || currentView!==state.currentView)return false;
    if(currentView==='tasks') {const key=state.taskArchiveView?'archive':'tasks';state.directoryStatus ||= {};state.directoryStatus[key]={loading:false,error:error.message};renderTasks();}
    if (!quiet) toast(error.message, true);
    return false;
  }
}

const communicationUI = createCommunicationUI({ api, notify: toast, confirmDialog,
  renderAvatar: (agent, className = '') => `<span class="agent-card-avatar ${esc(roleColor(agent))} ${esc(className)}" aria-hidden="true">${esc(initialsOf(agent))}</span>`,
  renderConsole: (stream, result, agent) => {
    if (result.refresh) for (const cache of [consoleContentCache, promptSnapshotCache]) for (const key of cache.keys()) if (key.startsWith(result.basePath + '/')) cache.delete(key);
    renderChatStream(result.events.map(event => ({ ...event, contentBase: result.basePath })), agent, { stream, runId: null, traces: result.traces.map(trace => ({ ...trace, contentBase: result.basePath })), boundary: result.boundary, historical: result.historical, hasMore: result.hasMore, showEmpty: result.showEmpty });
  },
  onRead: () => refreshNavigation(),
  prepareContent: () => Promise.all([loadVendor("marked"), loadVendor("dompurify")]),
  renderContent: (content, mentions) => formatCommunicationContent(content, { parse: window.marked?.parse, sanitize: window.DOMPurify?.sanitize, mentions }),
  navigate: (id) => { state.selectedChatId = id; setView("communication"); }
});
session.presentationPreferences = readPreferences();
applyPreferences(document, session.presentationPreferences);
const mcpMarketplaceUI = createMcpMarketplaceUI({api, esc, openModal, closeModal, confirmDialog, toast, actionMenu, headerActions:$('#mcp-marketplace-header-actions')});
const marketplaceUI = createMarketplaceUI({api, esc, openModal, closeModal, confirmDialog, toast, actionMenu, headerActions:$('#marketplace-header-actions')});
const settingsUI = createSettingsUI({
  api, notify: toast, clearInvalid, setInvalid,
  openModal, closeModal, confirmDialog,
  onResetStarted: () => { session.resetRequestActive = true; $("#modal-close").disabled = true; state.eventSource?.close(); communicationUI.unmount(); },
  onResetFailed: () => { session.resetRequestActive = false; $("#modal-close").disabled = false; },
  onDataReset: (next) => { location.replace(next); },
  onWorkspaceSaved: (settings) => { state.settings = settings; },
  navigate: (page) => { state.settingsPage = page; setView("settings"); },
  getPreferences: () => session.presentationPreferences,
  updatePreferences: (value) => {
    session.presentationPreferences = normalizePreferences(value);
    applyPreferences(document, session.presentationPreferences);
    return savePreferences(session.presentationPreferences);
  },
});
window.addEventListener("storage", (event) => {
  if (event.key !== PREFERENCES_KEY && event.key !== null) return;
  session.presentationPreferences = readPreferences();
  applyPreferences(document, session.presentationPreferences);
  settingsUI.syncPreferences();
});

/* ---------- 壳层 ---------- */
function renderShell() {
  $$('[data-header-view]').forEach(host => { host.hidden = host.dataset.headerView !== state.currentView; });
  const count = state.navigationNotifications?.taskAttentionCount ?? 0;
  // The attention count appears once, on 待我处理; 任务中心 no longer duplicates it.
  const inboxCount = $("#nav-inbox-count"); inboxCount.textContent = count; inboxCount.hidden = !count; inboxCount.setAttribute('aria-label', $t("{0} 项待你处理", [count]));
  const unread = state.navigationNotifications?.communicationUnreadCount ?? state.communicationUnreadCount ?? 0;
  $("#nav-communication-count").textContent = unread;
  $("#nav-communication-count").hidden = !unread;
  $("#nav-communication-count").setAttribute("aria-label", $t("{0} 条未读消息", [unread]));
  const names = { inbox: $t("待我处理"), overview: $t("总览"), tasks: $t("任务"), automations: $t("自动化"), teams: $t("团队"), workflows: $t("工作流"), agents: $t("数字员工"), roles: $t("角色"), manual: $t("开发手册"), workspace: $t("任务空间"), settings: $t("设置"), marketplace: $t("插件"), "mcp-marketplace": "MCP" };
  $("#breadcrumb-current").textContent = state.currentView === "communication" ? $t("沟通")
    : state.currentView === "tasks" && state.taskArchiveView ? $t("归档历史") : names[state.currentView];
  const icon = $("#topbar-icon");
  if (icon?.dataset) icon.dataset.viewIcon = state.currentView;
  renderTitleCount();
}

let navigationRequest = null;
async function refreshNavigation() {
  if(document.visibilityState==='hidden')return;
  if (session.resetRequestActive || document.visibilityState === "hidden" || navigationRequest) return;
  const connectionOnly = !state.businessReady;
  navigationRequest = api(connectionOnly ? '/api/bootstrap?view=connection' : '/api/notifications');
  try { const result = await navigationRequest; if(connectionOnly)state.businessReady = result.businessReady;else state.navigationNotifications = result; renderShell(); if(state.currentView==='inbox' && !$('#modal-backdrop').open && await refreshInbox())renderInbox(); }
  catch { /* Keep the last confirmed count until the next visible poll. */ }
  finally { navigationRequest = null; }
}

function setView(view, { replace = false, taskArchiveView = state.taskArchiveView } = {}) {
  if (view === "workspace" && state.selectedRunId) {
    const reading = workspaceView();
    reading.tab = "collaboration";
    reading.collabView = "records";
  }
  ++refreshRequest;++directoryRequest;clearTimeout(directoryTimer);
  closeFloatingLists(document);
  if(view!=='workspace' && state.currentView==='workspace'){
    const reading = workspaceView();
    const media = $('#working-directory-panel [data-media-preview]');
    media?.querySelector('audio, video').pause();
    rememberDirectoryReading(reading);
    delete reading.pendingMediaPreview;
    releaseMediaPreview(media);
  }
  if (view !== "automations") automationUI.unmount();
  if (view !== "communication") communicationUI.unmount();
  if (view !== "settings") settingsUI.unmount();
  if (view !== "mcp-marketplace") mcpMarketplaceUI.unmount();
  if (view !== "marketplace") marketplaceUI.unmount();
  if (view !== "workspace") {
    lanes.dispose();
    if(state.selectedRunId){const reading=workspaceView();reading.collaborationRequest=(reading.collaborationRequest||0)+1;reading.collaborationPending=null;reading.collaborationLoading=false;}
    if (state.eventSource?.runId) { state.eventSource.close(); state.eventSource = null; }
    clearTimeout(session.workspaceRefreshTimer); clearTimeout(session.consoleRenderTimer);
    session.workspaceRefreshTimer = null; session.consoleRenderTimer = null;
    session.workspaceRequest++;
  }
  if (view !== "manual") disposeManualGraphs();
  if (view !== "workflows") disposeWorkflowGraphs("templates");
  if (view !== "workspace") disposeWorkflowGraphs("task");
  if(view!=='workspace'){consolePages.clear();consoleContentCache.clear();promptSnapshotCache.clear();}
  state.currentView = view;
  if (view === "tasks") state.taskArchiveView = Boolean(taskArchiveView);
  if(view==='tasks'){const key=state.taskArchiveView?'archive':'tasks';state.directoryStatus ||= {};state.directoryStatus[key]={loading:true,error:null};}
  const path = view === "workspace" && state.selectedRunId ? `/runs/${encodeURIComponent(state.selectedRunId)}`
    : view === "automations" ? "/automations" + (state.automationId ? "/" + encodeURIComponent(state.automationId) : "")
    : view === "communication" ? "/communication" + (state.selectedChatId ? "/" + encodeURIComponent(state.selectedChatId) : "")
    : view === "tasks" && state.taskArchiveView ? "/tasks/archive"
    : view === "settings" ? `/settings/${state.settingsPage}`
    : view === "manual" ? `/manual/${state.manualPage}` : `/${view}`;
  if (location.pathname !== path) history[replace ? "replaceState" : "pushState"]({}, "", path);
  const navFor = view === "workspace" ? (state.workspace?.run.task.kind === "automation" ? "automations" : "tasks") : view; /* 任务空间从任务中心进入，高亮任务中心 */
  $$(".nav-item").forEach((item) => {
    const active = item.dataset.view === navFor;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  $$(".view").forEach((item) => item.classList.toggle("active", item.id === `${view}-view`));
  render();
  if (view !== "workspace" && view !== "communication") refresh({ quiet: true });
  window.scrollTo({ top: 0 });
}

document.addEventListener('toggle', event => {
  const menu = event.target;
  if (!menu.matches?.('.action-menu')) return;
  const summary = menu.querySelector('summary'), list = menu.querySelector('.action-menu-list');
  const popup = createFloatingList(summary, list, { minWidth:200, onClose:() => { menu.open = false; summary.setAttribute('aria-expanded', 'false'); } });
  summary.setAttribute('aria-expanded', String(menu.open));
  if (menu.open) { list.querySelectorAll('button').forEach(button => button.setAttribute('role','menuitem')); popup.open(); if(menu.dataset.focusIndex!==undefined){list.querySelectorAll('button:not(:disabled)')[Number(menu.dataset.focusIndex)]?.focus();delete menu.dataset.focusIndex;} } else popup.close();
}, true);
document.addEventListener('keydown', event => {
  const menu = event.target.closest('.action-menu');
  if (!menu) return;
  const items = [...menu.querySelectorAll('button:not(:disabled)')], index = items.indexOf(document.activeElement);
  if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?items.length-1:index<0?(event.key==='ArrowDown'?0:items.length-1):(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
    if(menu.open)items[next]?.focus();else{menu.dataset.focusIndex=String(next);menu.open=true;}
  }
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector('summary').focus(); }
});
document.addEventListener('click', event => { const menu = event.target.closest('.action-menu'); if (event.target.closest('.action-menu-list button')) { menu.open = false; closeFloatingLists(menu); } }, true);

function openCommandPalette() {
  const commands = [
    {label:$t("新建任务"),group:$t("快速操作"),run:()=>newTaskModal()}, {label:$t("新建自动化"),group:$t("快速操作"),run:()=>newTaskModal({automation:true})},
    {label:$t("发起沟通"),group:$t("快速操作"),run:()=>{setView('communication');communicationUI.newConversation();}},
    {label:$t("创建数字员工"),group:$t("快速操作"),run:()=>newAgentModal()}, {label:$t("创建团队"),group:$t("快速操作"),run:()=>newTeamModal()}, {label:$t("新建工作流"),group:$t("快速操作"),run:()=>workflowModal()},
    ...NAVIGATION.filter(item=>!['manual'].includes(item.id)).map(item=>({label:item.label, group:$t("跳转"), view:item.id, run:()=>setView(item.id)})),
    {label:$t("设置"),group:$t("跳转"),view:'settings',run:()=>setView('settings')}];
  commands.push({label:document.documentElement.hasAttribute('data-sidebar-collapsed')?$t("展开侧栏"):$t("收起侧栏"),group:$t("显示"),run:toggleSidebar});
  openModal(`<h2>${$t("搜索或执行命令")}</h2><div class="command-query-wrap"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input id="command-query" type="search" aria-label="${$t("搜索命令")}" placeholder="${$t("输入页面或操作名称…")}" autocomplete="off"></div><div id="command-results" role="listbox" aria-label="${$t("命令")}"></div><p class="field-hint"><kbd>↑</kbd><kbd>↓</kbd> ${$t("选择")} · <kbd>Enter</kbd> ${$t("打开")} · <kbd>Esc</kbd> ${$t("关闭")}</p>`);
  $('#modal-content').closest('.modal').classList.add('command-dialog');
  const input = $('#command-query'), results = $('#command-results');
  // Command labels are translated; key the shortcut hints by the same wording.
  const hints = { [$t("新建任务")]:'C', [$t("新建自动化")]:'⇧C', [$t("发起沟通")]:'M', [$t("待我处理")]:'G I', [$t("任务")]:'G T', [$t("数字员工")]:'G E', [$t("设置")]:'⌘,' };
  const hintMarkup = label => { const hint = hints[label]; return hint ? hint.split(' ').map(key => `<kbd>${esc(key)}</kbd>`).join('') : ''; };
  let matches = commands, index = 0;
  function paint() { results.innerHTML=matches.length ? matches.map((item,i)=>`${i === 0 || matches[i-1].group !== item.group ? `<p class="command-group">${esc(item.group)}</p>` : ''}<button type="button" role="option" aria-selected="${i===index}" data-command-index="${i}"><span class="command-icon ${item.view ? 'nav-icon' : ''}" ${item.view ? `data-view="${item.view}"` : ''} aria-hidden="true">${item.view ? '' : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 5v14M5 12h14"/></svg>'}</span><span>${esc(item.label)}</span><small>${hintMarkup(item.label) || esc(item.group)}</small></button>`).join('') : `<p class="field-hint">${$t("没有匹配的命令")}</p>`; }
  const run = i => {const command=matches[i]; if(command){closeModal();command.run();}};
  input.oninput=()=>{matches=commands.filter(item=>item.label.toLowerCase().includes(input.value.trim().toLowerCase())); index=0; paint();};
  input.onkeydown=event=>{if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();index=(index+(event.key==='ArrowDown'?1:-1)+matches.length)%Math.max(matches.length,1);paint();results.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});} if(event.key==='Enter'){event.preventDefault();run(index);}};
  results.onclick=event=>{const button=event.target.closest('[data-command-index]');if(button)run(Number(button.dataset.commandIndex));};
  paint(); input.focus();
}
function toggleSidebar() {
  const collapsed = document.documentElement.toggleAttribute('data-sidebar-collapsed');
  const button = $('[data-toggle-sidebar]');
  button.setAttribute('aria-label',collapsed ? $t("展开侧栏") : $t("收起侧栏"));
  button.title = $t("{0}侧栏 ⌘\\", [collapsed ? $t("展开") : $t("收起")]);
}

const inboxLabels = {
  awaiting_human: $t("等待你的澄清"),
  awaiting_acceptance: $t("待你验收"),
  failed: $t("执行中断"),
  paused: $t("已暂停"),
  blocked: $t("等待恢复")
};
const inboxGroups = TASK_ATTENTION_STATUSES.map(status => [status, inboxLabels[status]]);
let inboxRequest = 0, inboxPreviewRequest = 0, inboxDetailRunning = false, inboxDetailAgain = false;
const inboxDrafts = new Map(), inboxAnswered = new Map();
function inboxVisibleGroups() { return state.inboxView === 'recent' ? [['done',$t("最近已处理")]] : inboxGroups; }
function inboxTasks() { return inboxVisibleGroups().flatMap(([status]) => state.inboxResults?.[status]?.tasks || []); }
function advanceInbox(taskId) {
  const tasks = inboxTasks(), index = tasks.findIndex(task => task.id === taskId);
  const following = index < 0 ? tasks : [...tasks.slice(index+1), ...tasks.slice(0,index)];
  state.inboxReceipt = null;
  state.inboxSelection = following[0]?.id || null;
}
function inboxFacts(task, workspace = state.inboxDetails?.[task.id]) {
  const run = workspace?.run, question = workspace?.pendingQuestions?.find(item => item.recipient?.type === 'human');
  const agent = run?.participants?.find(item => item.id === question?.sender?.id) || question?.sender;
  const failedTrace = workspace?.traces?.filter(item => item.status === 'failed').at(-1);
  const failedAgent = run?.participants?.find(item => item.id === failedTrace?.agentId);
  const error = $tm(run?.failure?.message || failedTrace?.error?.message || failedTrace?.error || '');
  const reason = $tm(run?.blockedReason || run?.pauseReason || '');
  const description = task.inboxAnsweredAt ? $t("你已回答") : ({
    awaiting_human: question ? $t("{0} 向你提问", [agent?.name || $t("任务成员")]) : $t("等待你的澄清"),
    awaiting_acceptance: $t("{0} 提交了验收", [run?.manager?.name || $t("项目经理")]),
    failed: failedAgent ? $t("{0} 执行失败", [failedAgent.name]) : $t("执行失败"),
    paused: reason || $t("任务已暂停"), blocked: reason || $t("等待恢复"), done: $t("你确认了完成"),
  })[task.status] || statusText[task.status];
  const summary = task.inboxAnsweredAt ? task.inboxAnswer : question?.content || error || run?.acceptanceRequest?.summary || reason || task.objective || '';
  return {run, question, agent, error, reason, description, summary};
}
async function refreshInbox() {
  const request = ++inboxRequest, view = state.inboxView || 'pending', groups = inboxVisibleGroups();
  state.inboxLoading = !state.inboxResults || state.inboxLoadedView !== view;
  if (state.inboxLoading) renderInbox();
  const current = () => request === inboxRequest && state.currentView === 'inbox' && (state.inboxView || 'pending') === view;
  const previous = JSON.stringify([state.inboxResults,state.inboxErrors,state.inboxDetails]);
  const results = await Promise.allSettled(groups.map(async ([status]) => [status, await api('/api/tasks?' + new URLSearchParams({status,archived:'false',page:String(status === 'done' ? 1 : state.inboxPages?.[status] || 1),pageSize:'20'}))]));
  if (!current()) return;
  const next = {}, errors = {};
  results.forEach((result,index) => { if (result.status === 'fulfilled') next[result.value[0]] = result.value[1]; else errors[groups[index][0]] = result.reason.message; });
  if (view === 'recent' && next.done) {
    // No date filter exists in the task directory: retain its latest 20 completed tasks.
    const answered = [...inboxAnswered.values()].filter(task => new Date(task.inboxAnsweredAt).toDateString() === new Date().toDateString());
    const tasks = [...answered, ...next.done.tasks.filter(task => !answered.some(item => item.id === task.id))]
      .sort((a,b) => new Date(b.inboxAnsweredAt || b.updatedAt) - new Date(a.inboxAnsweredAt || a.updatedAt)).slice(0,20);
    next.done = {...next.done,tasks,total:tasks.length,totalPages:1};
  }
  // Directory rows are already confirmed facts. Paint them before their
  // independent compact details, retaining explicit loading in the preview.
  // Cached details survive unchanged rows: a poll only refetches rows whose
  // run, run status or task update changed, so an idle inbox costs five small
  // directory queries instead of one workspace read per visible task.
  const cachedDetails = state.inboxDetails || {}, details = {}, queue = [];
  for (const task of Object.values(next).flatMap(result => result.tasks)) {
    const run = task.runs?.[0];
    if (!run) continue;
    const signature = `${run.id}:${run.status}:${task.updatedAt}`;
    const cached = cachedDetails[task.id];
    // A failed read is cached briefly instead of retried on every poll.
    if (cached && !cached.loading && cached.signature === signature && (!cached.error || Date.now() - cached.errorAt < 30000)) { details[task.id] = cached; continue; }
    details[task.id] = { loading: true, signature };
    queue.push({ task, signature });
  }
  state.inboxResults = next; state.inboxErrors = errors; state.inboxDetails = details;
  state.inboxLoading = false; state.inboxLoadedView = view;
  renderInbox();
  const changed = previous !== JSON.stringify([next,errors,details]);
  if (!current()) return changed;
  if (!queue.length) return changed;
  if (inboxDetailRunning) { inboxDetailAgain = true; return changed; }
  inboxDetailRunning = true;
  let paintQueued = false;
  const paintDetails = () => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => { paintQueued = false; if (current()) renderInbox(); });
  };
  // Keep detail reads bounded to the visible pages and four concurrent requests.
  void (async () => {
    try {
      await Promise.all(Array.from({length:Math.min(4,queue.length)}, async () => {
        while (queue.length && current()) {
          const { task, signature } = queue.shift(), run = task.runs[0];
          let detail;
          try { detail = await api(`/api/runs/${encodeURIComponent(run.id)}/workspace?view=compact`); }
          catch (error) { detail = {error:error.message}; }
          if (!current()) return;
          if (state.inboxDetails[task.id]?.loading && state.inboxDetails[task.id].signature === signature) state.inboxDetails[task.id] = detail.error ? { error: detail.error, signature, errorAt: Date.now() } : { ...detail, signature };
          paintDetails();
        }
      }));
    } finally {
      inboxDetailRunning = false;
      if (inboxDetailAgain) { inboxDetailAgain = false; void refreshInbox(); }
    }
  })();
  return changed;
}
function inboxStatusIcon(status) {
  return `<span class="task-state-icon" data-status-tone="${statusTone(status)}" aria-hidden="true">${statusShape(status)}</span>`;
}
function renderInbox() {
  const host = $('#inbox-content'), focusedId = document.activeElement?.dataset.inboxSelect;
  const chips = `<div class="inbox-chips" role="group" aria-label="${$t("待办视图")}">${[['pending',$t("待处理")],['recent',$t("最近已处理")]].map(([id,label]) => `<button class="inbox-chip" data-inbox-view="${id}" aria-pressed="${(state.inboxView || 'pending') === id}">${label}</button>`).join('')}</div>`;
  const header = $('#inbox-header-actions');
  if (header.innerHTML !== chips) header.innerHTML = chips;
  if (state.inboxLoading || !state.inboxResults) { host.innerHTML = `<div class="directory-empty" role="status">${$t("正在读取事项…")}</div>`; return; }
  const tasks = inboxTasks();
  const total = Object.values(state.inboxResults).reduce((sum, group) => sum + group.total, 0);
  const totalCount = $('#inbox-total-count');
  if (totalCount) { totalCount.textContent = String(total); totalCount.hidden = !total; }
  setTitleCount('inbox', total);
  renderTitleCount();
  if (!state.inboxReceipt && !tasks.some(task => task.id === state.inboxSelection)) state.inboxSelection = tasks[0]?.id;
  const list = inboxVisibleGroups().map(([status,label]) => {
    const result = state.inboxResults[status];
    if (state.inboxErrors[status]) return `<section><h3>${inboxStatusIcon(status)}${label}</h3><p role="alert">${esc(state.inboxErrors[status])}</p><button class="small-button" data-inbox-retry>${$t("重试")}</button></section>`;
    if (!result?.tasks.length) return '';
    return `<section><h3>${inboxStatusIcon(status)}${label}<span class="inbox-group-count">${result.total}</span></h3>${result.tasks.map(task => {
      const facts = inboxFacts(task), agent = facts.agent;
      return `<button class="inbox-item ${state.inboxSelection === task.id ? 'selected' : ''}" data-inbox-select="${esc(task.id)}" aria-pressed="${state.inboxSelection === task.id}">${inboxStatusIcon(task.inboxAnsweredAt ? 'done' : task.status)}<strong>${esc(task.title)}</strong><time title="${esc(exactTime(task.inboxAnsweredAt || task.updatedAt))}">${timeAgo(task.inboxAnsweredAt || task.updatedAt)}</time><span class="inbox-item-description">${agent ? `<span class="stack-avatar ${esc(roleColor(agent))}" aria-hidden="true">${esc(initialsOf(agent))}</span>` : ''}${esc(facts.description)}</span><span class="inbox-item-summary">${esc(facts.summary)}</span></button>`;
    }).join('')}${result.totalPages > 1 ? `<div class="inbox-pagination"><button class="small-button" data-inbox-status="${status}" data-inbox-page="${result.page-1}" ${result.page === 1 ? 'disabled' : ''}>${$t("上一页")}</button><span>${result.page} / ${result.totalPages}</span><button class="small-button" data-inbox-status="${status}" data-inbox-page="${result.page+1}" ${result.page >= result.totalPages ? 'disabled' : ''}>${$t("下一页")}</button></div>` : ''}</section>`;
  }).join('');
  if (!list && !state.inboxReceipt) {
    ++inboxPreviewRequest;
    host.innerHTML = `<div class="directory-empty"><strong>${state.inboxView === 'recent' ? $t("暂无最近处理记录") : $t("暂时没有待处理事项")}</strong><span>${state.inboxView === 'recent' ? $t("完成确认或回答问题后，可在这里回看。") : $t("需要你回答、验收或恢复时，任务会出现在这里。")}</span></div>`;
    return;
  }
  // Preserve the live composer DOM during polling, including IME, focus, selection and scroll.
  if (!host.querySelector('.inbox-layout')) host.innerHTML = `<div class="inbox-layout"><div class="inbox-list"></div><section class="inbox-preview" aria-label="${$t("事项详情")}"><div id="inbox-preview-content"></div></section></div>`;
  host.querySelector('.inbox-list').innerHTML = list;
  if (focusedId) host.querySelector(`[data-inbox-select="${CSS.escape(focusedId)}"]`)?.focus({preventScroll:true});
  const task = state.inboxReceipt || tasks.find(item => item.id === state.inboxSelection);
  const key = JSON.stringify([task,state.inboxDetails?.[task?.id]]), target = $('#inbox-preview-content');
  if (task && target.dataset.key !== key) { target.dataset.key = key; void renderInboxPreview(task); }
  else if (!task) { ++inboxPreviewRequest; target.innerHTML = ''; }
}
async function renderInboxPreview(task) {
  const request = ++inboxPreviewRequest, target = $('#inbox-preview-content');
  const valid = () => request === inboxPreviewRequest && target.isConnected && state.currentView === 'inbox';
  if (target.dataset.taskId !== task.id) {
    target.dataset.taskId = task.id;
    target.innerHTML = `<div class="directory-empty" role="status" aria-busy="true">${$t("正在读取事项详情…")}</div>`;
  }
  try {
    const cached = state.inboxDetails?.[task.id];
    if (cached?.loading) {
      if (target.querySelector('[data-inbox-answer]')?.dataset.taskId === task.id) return;
      target.innerHTML = `<div class="directory-empty" role="status" aria-busy="true">${$t("正在读取事项详情…")}</div>`; return;
    }
    if (cached?.error) throw new Error(cached.error);
    const workspace = cached || (task.runs?.[0] ? await api(`/api/runs/${encodeURIComponent(task.runs[0].id)}/workspace?view=compact`) : {});
    if (!valid()) return;
    const {run,question,agent,error} = inboxFacts(task,workspace), answered = Boolean(task.inboxAnsweredAt);
    let body = '', answerMarkup = '', collaboration, answerContext, headline = task.title;
    if (run && question && !answered) {
      collaboration = await api(`/api/runs/${encodeURIComponent(run.id)}/collaboration?limit=100`);
      if (!valid()) return;
    }
    if (answered) {
      const original = task.inboxQuestion;
      body = `<div class="inbox-summary"><strong>${$t("任务内容")}</strong><p>${esc(run?.task?.objective || task.objective || $t("未记录任务内容。"))}</p></div>${task.inboxContext ? `<blockquote class="inbox-context"><strong>${$t("原始上下文")}</strong><p>${esc(task.inboxContext.content)}</p></blockquote>` : ''}<h3>${$t("原问题")}</h3><p>${esc(original?.content || $t("此处理记录未保存原问题，可在任务工作区查看。"))}</p><h3>${$t("你的回答")}</h3><p>${esc(task.inboxAnswer || '')}</p>`;
    } else if (task.status === 'awaiting_human' && question) {
      const trace = workspace.traces?.find(item => item.id === question.traceId);
      const dispatch = workspace.dispatches?.find(item => item.waitingMessageId === question.id);
      const contextId = question.startMessageId || trace?.inputMessageId || dispatch?.sourceMessageId;
      const context = collaboration?.items?.find(item => item.id === contextId);
      answerContext = context;
      const name = agent?.name || $t("任务成员"), draftKey = `${run.id}:${question.id}`;
      headline = $t("{0} 需要你的澄清", [name]);
      const workflowNode = workflowDisplay(run.task?.workflowSnapshot)?.nodes?.find(item => item.id === question.workflowNodeId);
      const node = workflowNode?.title || workflowNode?.name || question.workflowNodeId || '';
      body = `<div class="inbox-breadcrumb"><span>${esc(node)}</span><time title="${esc(exactTime(question.createdAt))}">${timeAgo(question.createdAt)}</time></div><blockquote class="inbox-context"><strong>${$t("上下文{0}", [context?.from ? ` · ${$t("{0} 的交接", [esc(context.from)])}` : ''])}</strong><p>${esc(context?.content || $t("当前分页中没有该问题的原始上文，请打开任务工作区查看完整记录。"))}</p></blockquote><div class="inbox-question"><span class="agent-card-avatar ${esc(roleColor(agent))}" aria-hidden="true">${esc(initialsOf(agent))}</span><div><strong>${esc(name)}</strong><span class="field-hint"> ${$t("向你提问")}</span><p>${esc(question.content)}</p></div></div>`;
      answerMarkup = `<form class="inbox-answer" data-inbox-answer data-run-id="${esc(run.id)}" data-question-id="${esc(question.id)}" data-task-id="${esc(task.id)}"><label class="sr-only" for="inbox-answer-text">${$t("回答 {0} 的问题", [esc(name)])}</label><textarea id="inbox-answer-text" name="content" rows="3" required placeholder="${$t("输入回答，发送后 {0} 会继续执行", [esc(name.split(' · ')[0])])}">${esc(inboxDrafts.get(draftKey) || '')}</textarea><div class="inbox-answer-actions"><span class="field-hint">${$t("Enter 发送 · Shift + Enter 换行")}</span><button type="submit" class="primary-button">${$t("发送回答")}</button></div><p role="alert" data-inbox-answer-error hidden></p></form>`;
    } else if (task.status === 'awaiting_acceptance') {
      const acceptance = acceptanceReview(workspace);
      let files = '', fileError = '';
      if (run?.artifactCount) {
        try { const artifacts = await api(`/api/runs/${encodeURIComponent(run.id)}/artifacts?limit=20`); files = (artifacts.items || []).filter(item=>item.name).map(item=>`<button class="inbox-file-chip" data-inbox-artifact="${esc(item.id)}" data-run-id="${esc(run.id)}" title="${$t("查看已保存的交付快照")}"><span class="file-kind">${esc((item.name.split('.').at(-1) || 'FILE').slice(0,4).toUpperCase())}</span>${esc(item.name)}</button>`).join(''); if(artifacts.hasMore)files += `<button class="text-action" data-open-run="${esc(run.id)}">${$t("在任务工作区查看其余记录")}</button>`; }
        catch(error) { fileError = `<p role="alert">${$t("交付文件读取失败：{0}", [esc(error.message)])}</p>`; }
      }
      body = `<div class="inbox-summary"><strong>${$t("经理总结")}</strong><p>${esc(run?.acceptanceRequest?.summary || $t("请核对交付文件与原任务要求。"))}</p></div><h3>${$t("{0} 项交付文件", [run?.artifactFileCount ?? run?.artifactCount ?? 0])}</h3><div class="inbox-files">${files}${fileError}</div><details class="inbox-criteria"><summary>${$t("验收标准")}</summary>${acceptanceCriteriaMarkup(acceptance || {criteria:[]})}</details>${run ? `<div class="inbox-review-actions">${acceptance?.verified ? `<button class="primary-button" data-inbox-confirm="${esc(run.id)}">${$t("确认完成")}</button>` : ''}<button class="ghost-button" data-open-run="${esc(run.id)}">${$t("继续咨询")}</button></div>` : ''}`;
    } else if (task.status === 'failed') {
      body = `<h3>${$t("执行中断")}</h3><pre class="inbox-error">${esc(error || $t("没有记录错误原文，请查看任务控制台。"))}</pre>${run ? `<button class="primary-button" data-open-run="${esc(run.id)}">${$t("查看恢复选项")}</button>` : ''}`;
    } else if (['paused','blocked'].includes(task.status)) {
      const timeline = run ? await api(`/api/runs/${encodeURIComponent(run.id)}/timeline?kind=run_paused,run_blocked&limit=1`) : {};
      const reason = timeline.items?.[0]?.summary;
      body = `<h3>${task.status === 'paused' ? $t("暂停原因") : $t("等待恢复")}</h3><p>${esc($tm(reason) || inboxFacts(task,workspace).reason || $t("请查看任务中的暂停或阻塞记录。"))}</p>${run ? `<button class="primary-button" data-open-run="${esc(run.id)}">${$t("查看并继续")}</button>` : ''}`;
    } else body = `<div class="inbox-summary"><strong>${$t("任务内容")}</strong><p>${esc(run?.task?.objective || task.objective || $t("未记录任务内容。"))}</p></div><h3>${$t("处理结果")}</h3><p>${esc(run?.acceptanceRequest?.summary || run?.summary || $t("你已确认任务完成。"))}</p>`;
    if (!valid()) return;
    const activeDraft = target.querySelector('#inbox-answer-text');
    if (task.status === 'awaiting_human' && !answered && activeDraft && target.querySelector('[data-question-id]')?.dataset.questionId === question?.id) return;
    target.innerHTML = `<div class="inbox-preview-reading">${pill(answered ? 'done' : task.status)}<div class="inbox-task-heading"><h2>${esc(task.title)}</h2>${run ? `<button class="text-action" data-open-run="${esc(run.id)}">${$t("打开任务工作区")}</button>` : `<button class="text-action" data-goto="tasks">${$t("前往任务中心")}</button>`}</div>${headline !== task.title ? `<h3>${esc(headline)}</h3>` : ''}${body}</div>${answerMarkup}`;
    const form = target.querySelector('[data-inbox-answer]');
    if (form) {
      const input = form.querySelector('textarea'), key = `${run.id}:${question.id}`;
      form.inboxQuestion = question; form.inboxContext = answerContext;
      input.oninput = () => inboxDrafts.set(key,input.value);
      input.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); form.requestSubmit(form.querySelector('[type=submit]')); } };
      form.onsubmit = sendInboxAnswer;
    }
  } catch (error) { if (valid()) { delete target.dataset.key; target.innerHTML = `<p role="alert">${esc(error.message)}</p><button class="small-button" data-inbox-retry>${$t("重试")}</button>`; } }
}
async function sendInboxAnswer(event) {
  event.preventDefault();
  const form = event.currentTarget, input = form.querySelector('textarea'), content = input.value.trim();
  if (!content || form.dataset.sending) return;
  const {runId,questionId,taskId} = form.dataset, task = inboxTasks().find(item => item.id === taskId);
  const question = form.inboxQuestion || state.inboxDetails?.[taskId]?.pendingQuestions?.find(item => item.id === questionId);
  form.dataset.sending = 'true'; input.readOnly = true; form.querySelectorAll('button').forEach(button => button.disabled = true);
  const errorBox = form.querySelector('[data-inbox-answer-error]'); errorBox.hidden = true;
  try {
    await api(`/api/runs/${encodeURIComponent(runId)}/messages`, {method:'POST',body:JSON.stringify({recipientAgentId:null,replyToMessageId:questionId,content,attachmentIds:[]})});
    inboxDrafts.delete(`${runId}:${questionId}`);
    if (task) inboxAnswered.set(taskId,{...task,inboxAnsweredAt:new Date().toISOString(),inboxAnswer:content,inboxQuestion:question,inboxContext:form.inboxContext});
    toast($t("回答已发送"));
    if (state.currentView !== 'inbox' || state.inboxSelection !== taskId || state.inboxView === 'recent') return;
    advanceInbox(taskId);
    await refreshInbox();
    if (state.currentView !== 'inbox') return;
    renderInbox();
  } catch (error) { if (form.isConnected) { errorBox.textContent = error.message; errorBox.hidden = false; } }
  finally { delete form.dataset.sending; input.readOnly = false; form.querySelectorAll('button').forEach(button => button.disabled = false); }
}

/* ---------- 总览 ---------- */
function renderOverview() {
  const active = state.runs.filter((run) => taskMatchesFilter(run.status, "active"));
  const attention = state.runs.filter((run) => taskNeedsAttention(run.status));
  const counts=state.overviewCounts || {runs:{},tasks:{},artifacts:0};
  const attentionCount=Object.entries(counts.runs).filter(([status])=>taskNeedsAttention(status)).reduce((n,[,count])=>n+count,0);
  const awaitingAcceptance=counts.runs.awaiting_acceptance || 0;
  const attentionSummary = awaitingAcceptance
    ? $t("含 {0} 个待你验收", [`<b>${awaitingAcceptance}</b>`])
    : attentionCount ? $t("有 {0} 个需要你处理", [`<b>${attentionCount}</b>`]) : $t("没有等待你的决策");
  const stats = [
    { label: $t("执行中 Run"), value: Object.entries(counts.runs).filter(([status])=>taskMatchesFilter(status,"active")).reduce((n,[,count])=>n+count,0), sub: attentionSummary },
    { label: $t("已完成任务"), value: counts.tasks.done || 0, sub: $t("共 {0} 个任务", [Object.values(counts.tasks).reduce((n,count)=>n+count,0)]) },
    { label: $t("文件产物"), value: counts.artifacts, sub: $t("已接纳的 Run 内快照") },
    { label: $t("可用数字员工"), value: state.agents.filter((agent) => agent.status === "active").length, sub: $t("可按需要编辑、停用或删除") },
  ];
  $("#stats-grid").innerHTML = stats.map((stat) => `
    <div class="stat-card"><div class="stat-top"><span>${stat.label}</span></div>
    <div class="stat-value">${stat.value}</div><div class="stat-sub">${stat.sub}</div></div>`).join("");

  const current = attention[0] || active[0];
  const currentNeedsAttention = current && taskNeedsAttention(current.status);
  $("#active-run-panel").innerHTML = `
    <div class="panel-header"><div><div class="panel-kicker">${currentNeedsAttention ? "NEEDS YOUR ACTION" : "ACTIVE RUN"}</div><h3 class="panel-title">${currentNeedsAttention ? $t("需要你处理") : $t("当前进行")}</h3></div>
    ${current ? `<button class="panel-link" data-open-run="${current.id}">${currentNeedsAttention ? taskActionLabel(current.status) : $t("进入任务空间")} →</button>` : ""}</div>
    ${current ? `<div class="run-card">
        <div class="run-card-top"><span class="run-name">${esc(current.task?.title || $t("执行中"))}</span>${pill(current.status)}</div>
        <p class="run-objective">${esc(current.task?.objective || "")}</p>
        <div class="run-meta"><span>${$t("{0} · {1} 条 Trace · {2} 个文件", [statusText[current.status] || current.status, current.traceCount || 0, current.artifactFileCount ?? current.artifactCount ?? 0])}</span><span>${esc(current.id)}</span></div>
      </div>` : `<div class="empty-state"><strong>${$t("没有进行中或待处理任务")}</strong>${$t("创建一个任务，Baton 会自动组建流程并开始交付。")}<br /><button class="primary-button compact" data-goto="tasks">${$t("去任务中心创建")}</button></div>`}`;

  const latest = state.events.slice(-6).reverse();
  $("#activity-panel").innerHTML = `
    <div class="panel-header"><div><div class="panel-kicker">SIGNAL</div><h3 class="panel-title">${$t("团队信号")}</h3></div></div>
    <div class="activity-list">${latest.length ? latest.map((event) => `
      <div class="activity-row">
        <div class="activity-avatar ${roleColor(event.actor)}">${esc((partyName(event.actor?.type, event.actor?.name) || "B").slice(0, 1))}</div>
        <div class="activity-copy"><p><strong>${esc(partyName(event.actor?.type, event.actor?.name) || "Baton")}</strong> · ${esc(runtimeAuditText(event).slice(0, 56))}${runtimeAuditText(event).length > 56 ? "…" : ""}</p>
        <time>${timeAgo(event.timestamp)} · ${KIND_LABEL[classifyEvent(event)] || esc(event.type)}</time></div>
      </div>`).join("") : `<div class="empty-state" style="margin:0"><strong>${$t("暂无记录")}</strong>${$t("执行事件会出现在这里。")}</div>`}</div>`;

  const team = state.teams[0];
  $("#team-panel").innerHTML = `
    <div class="panel-header"><div><div class="panel-kicker">TEAM</div><h3 class="panel-title">${esc(team?.name || $t("团队"))}</h3></div>
    <button class="panel-link" data-goto="teams">${$t("全部团队")} →</button></div>
    <div class="panel-body">
      ${(team?.members || []).map((agent) => `
        <div class="member-row">
          <div class="member-avatar ${roleColor(agent)}">${esc(initialsOf(agent))}</div>
          <div><span class="member-name">${esc(agent.name)}</span><span class="member-role">${agent.type === "human" || agent.id === "human_operator" ? $t("本机人类") : providerLabel(agent)}</span></div>
          <span class="member-status">${agent.type === "human" || agent.id === "human_operator" ? $t("人类成员") : `● ${agent.status === "active" ? $t("可用") : $t("停用@@status")}`}</span>
        </div>`).join("") || `<div class="directory-empty" role="status"><strong>${$t("还没有团队")}</strong>${$t("先创建业务数字员工，再组合成团队。")}</div>`}
      ${team ? `<div class="sysrole-note">${$t("团队用于批量选人；任务与群聊独立保存员工。")}</div>` : ""}
    </div>`;

  $("#task-panel").innerHTML = `
    <div class="panel-header"><div><div class="panel-kicker">TASKS</div><h3 class="panel-title">${$t("最近任务")}</h3></div>
    <button class="panel-link" data-goto="tasks">${$t("任务中心")} →</button></div>
    <div class="panel-body">
      ${[...state.tasks].sort((left, right) => Number(taskNeedsAttention(right.status)) - Number(taskNeedsAttention(left.status))).slice(0, 3).map((task) => `
        <button class="task-row" data-open-task="${task.id}" title="${$t("打开该任务的任务空间")}">
          <span class="task-priority ${taskNeedsAttention(task.status) ? "high" : ""}"></span>
          <span class="task-row-copy"><span class="task-row-title">${esc(task.title)}</span><span class="task-row-meta">${workspaceSummary(task)} · ${timeAgo(task.updatedAt)}</span></span>
          ${pill(task.status)}
        </button>`).join("") || `<div class="empty-state" style="margin:0"><strong>${$t("还没有任务")}</strong>${$t("从「新建任务」开始。")}</div>`}
    </div>`;
}

/* ---------- 任务中心 ---------- */
function taskMatchesChip(status, chip) {
  if (chip === 'attention') return taskNeedsAttention(status);
  if (chip === 'active') return ['planning', 'running', 'review'].includes(status);
  if (chip === 'done') return ['done', 'completed'].includes(status);
  return chip === 'all' || status === chip;
}

function taskGroupOrder(status) {
  if (status === 'paused') return 2;
  if (taskNeedsAttention(status)) return 0;
  if (['planning','running','review'].includes(status)) return 1;
  return status === 'backlog' ? 3 : 4;
}

function taskRowStatus(task, run) {
  const labels = { awaiting_human:$t("等待你的澄清"), awaiting_acceptance:$t("待你验收"), failed:$t("错误中断"), blocked:$t("错误中断"), backlog:$t("尚未开始"), done:$t("你已确认完成"), completed:$t("你已确认完成") };
  const label = autoRetryLabel(task.autoRetry) || labels[task.status] || statusText[task.status] || task.status;
  // Directory Run summaries may contain only IDs/status. Never invent details.
  const detail = task.status === 'awaiting_acceptance' && Number.isInteger(run?.artifactFileCount) ? $t("{0} 个文件", [run.artifactFileCount])
    : ['failed', 'blocked'].includes(task.status) ? $tm(run?.failure?.message) : '';
  return `<span>${esc(label)}</span>${detail ? `<span class="task-step-detail"> · ${esc(detail)}</span>` : ''}`;
}

function renderTasks() {
  closeFloatingLists($("#tasks-table"));
  const archiveView = state.taskArchiveView;
  const pageKey = archiveView ? "archive" : "tasks", loading = state.directoryStatus?.[pageKey];
  const directoryReady = Boolean(state.directoryPages?.[pageKey]);
  const candidates = state.taskCandidates || state.tasks.filter(task => !task.archivedAt);
  $("#tasks-heading").innerHTML = archiveView
    ? `<div><h2>${$t("归档历史")}</h2><p>${$t("归档的任务保留完整记录，可以恢复到任务中心或删除。")}</p></div>`
    : `<div><h2>${$t("任务")}<span class="tb-count">${candidates.length}</span></h2><p>${$t("创建任务、跟进协作与交接，并在这里确认交付。需要你处理的事项始终排在最前。")}</p></div>`;
  // Keep the form mounted so live refreshes preserve input, selection and focus.
  const mountSearch = !$("#task-search-form");
  if (mountSearch) {
    const search = state.taskSearch || {};
    $("#task-filter-bar").innerHTML = `<form id="task-search-form" class="task-search-form" role="search" aria-label="${$t("搜索任务")}">
      <div class="task-chips" role="group" aria-label="${$t("任务快捷视图")}"></div>
      <label class="task-search-name"><span class="sr-only">${$t("任务名称")}</span><input type="search" name="name" placeholder="${$t("筛选任务名称")}" value="${esc(search.name || "")}" /><kbd aria-hidden="true">/</kbd></label>
      <div class="task-filter-control"><button type="button" class="ghost-button" data-task-filters aria-expanded="false" aria-controls="task-filter-panel"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${$t("筛选")}</button>
        <div id="task-filter-panel" class="task-filter-panel" hidden>
          <label>${$t("任务状态")}<select name="status"><option value="all">${$t("全部状态")}</option>${["backlog", "planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused", "blocked", "failed", "done", "cancelled"].map(id => `<option value="${id}" ${search.status === id ? 'selected' : ''}>${statusText[id]}</option>`).join('')}</select></label>
          <label>${$t("工作流@@field")}<select name="workflow"><option value="all">${$t("全部工作流")}</option></select></label>
        </div>
      </div>
    </form>`;
  }
  const chips = [['all',$t("全部")], ['attention',$t("待我处理")], ['active',$t("进行中")], ['backlog',$t("草稿")], ['done',$t("已完成")]];
  const chipMarkup = chips.map(([id,label]) => `<button type="button" class="task-chip" data-task-chip="${id}" aria-pressed="${!archiveView && (state.taskChip || 'all') === id}">${label} <span class="task-chip-count">${!directoryReady && loading ? '—' : candidates.filter(task => taskMatchesChip(task.status,id)).length}</span></button>`).join('')
    + `<button type="button" class="task-chip" data-task-center-page="${archiveView ? 'current' : 'archive'}" aria-pressed="${Boolean(archiveView)}">${archiveView ? $t("返回任务") : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/></svg> ${$t("归档")}`}</button>`;
  const chipHost = $('#task-search-form .task-chips');
  if (chipHost.innerHTML !== chipMarkup) {
    const focusedChip = $('#task-search-form .task-chip:focus')?.dataset.taskChip;
    chipHost.innerHTML = chipMarkup;
    if (focusedChip) $(`[data-task-chip="${focusedChip}"]`)?.focus();
  }
  const workflowSelect = $("#task-search-form select[name=workflow]");
  const workflowNames = new Map([...(state.catalogReferences?.workflowTemplates||state.workflowTemplates),...(state.catalogReferences?.taskWorkflows||[])].map(item => [item.id, item.name]));
  for (const task of state.tasks) if (task.workflowTemplateId && !workflowNames.has(task.workflowTemplateId)) {
    workflowNames.set(task.workflowTemplateId, task.workflowSnapshot?.name || task.workflowTemplateId);
  }
  const workflowOptions = `<option value="all">${$t("全部工作流")}</option>${[...workflowNames].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join("")}`;
  if (workflowSelect.innerHTML !== workflowOptions) {
    const selection = mountSearch ? state.taskSearch.workflow : workflowSelect.value;
    workflowSelect.innerHTML = workflowOptions;
    workflowSelect.value = workflowNames.has(selection) ? selection : "all";
  }
  const actionMarkup = `<div class="task-layout-switch" role="group" aria-label="${$t("任务布局")}"><button type="button" class="small-button" data-task-layout="list" aria-label="${$t("列表")}" title="${$t("列表")}" aria-pressed="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg></button><button type="button" class="small-button" data-task-layout="board" aria-label="${$t("看板")}" title="${$t("看板")}" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="12" rx="1"/></svg></button></div><button type="button" class="primary-button" data-action="new-task"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>${$t("新建任务")}</button>`;
  const actionHost = $('#task-header-actions');
  if (!actionHost.innerHTML) actionHost.innerHTML = actionMarkup;
  const page = state.directoryPages?.[pageKey] || paginate([],1);
  if(!directoryReady && loading) {
    setTitleCount('tasks',NaN);
    $('#tasks-table').innerHTML=loading.error ? `<div class="directory-empty" role="alert"><strong>${$t("任务读取失败")}</strong>${esc(loading.error)}<button class="small-button" data-retry-directory>${$t("重试")}</button></div>` : `<div class="directory-empty is-loading" role="status" aria-busy="true"><strong>${$t("正在读取任务")}</strong>${$t("任务状态与列表正在加载。")}</div>`;
    return;
  }
  state.listPages[pageKey] = page.page;
  setTitleCount('tasks', archiveView ? page.total : candidates.length);
 const layout = state.taskLayout || 'list';
 $$('.task-layout-switch button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.taskLayout===layout)));
 if (!page.items.length) {
   $('#tasks-table').innerHTML = `<div class="directory-empty" role="status"><strong>${$t("没有匹配的任务")}</strong>${archiveView ? $t("请调整筛选条件，或清空任务名称查看归档任务。") : $t("请调整筛选条件，或清空任务名称查看全部任务。")}</div>`;
   return;
 }
 if(!archiveView && layout==='board') {
   const groups=[[$t("草稿"),'backlog',task=>task.status==='backlog'],[$t("进行中"),'running',task=>['planning','running','review','paused'].includes(task.status)],[$t("待我处理"),'awaiting_human',task=>task.status!=='paused'&&taskNeedsAttention(task.status)],[$t("已完成"),'done',task=>['done','completed','cancelled'].includes(task.status)]];
   $('#tasks-table').innerHTML=`<div class="task-board">${groups.map(([label,status,match])=>`<section><h3>${inboxStatusIcon(status)}${label} <small>${page.items.filter(match).length}</small></h3>${page.items.filter(match).map(task=>{
     const members = (task.memberAgentIds || []).slice(0,4).map(id => task.memberSnapshots?.find(agent => agent.id === id) || (state.catalogReferences?.agents || state.agents || []).find(agent => agent.id === id)).filter(Boolean);
     const boardStatus = autoRetryLabel(task.autoRetry) || statusText[task.status] || task.status;
     const action = task.status === 'backlog' ? 'data-edit-task' : 'data-open-task';
     const avatars = members.map(agent => `<span class="stack-avatar ${esc(roleColor(agent))}" title="${esc(agent.name)}">${esc(initialsOf(agent))}</span>`).join('');
     const status = ['backlog','done','completed'].includes(task.status) ? `<span class="task-row-members">${avatars}</span>`
       : `<span class="board-task-status" data-status-tone="${statusTone(task.status)}">${inboxStatusIcon(task.status)}${esc(boardStatus)}</span>`;
     return `<article class="board-task" data-board-task="${esc(task.id)}"><span class="task-workflow">${esc(workflowDisplay(task.workflowSnapshot)?.name || $t("默认协作"))}</span>
       <h4><button class="text-action" ${action}="${esc(task.id)}">${esc(task.title)}</button></h4>
       <div class="board-task-footer">${status}<time title="${esc(exactTime(task.updatedAt))}">${timeAgo(task.updatedAt)}</time></div></article>`;
   }).join('') || `<p class="field-hint">${$t("本页暂无任务")}</p>`}</section>`).join('')}</div>${paginationMarkup(page,pageKey)}`;
   return;
 }
 if (!archiveView) {
   const groups = [
     ['pinned',$t("已置顶"),'running',task => Boolean(task.pinnedAt)],
     ['attention',$t("待我处理"),'awaiting_human',task => task.status !== 'paused' && taskNeedsAttention(task.status)],
     ['active',$t("进行中"),'running',task => ['planning','running','review'].includes(task.status)],
     ['paused',$t("已暂停"),'paused',task => task.status === 'paused'],
     ['backlog',$t("草稿"),'backlog',task => task.status === 'backlog'],
     ['done',$t("已完成"),'done',task => ['done','completed','cancelled'].includes(task.status)],
   ];
   $('#tasks-table').innerHTML = `<div class="task-list">${groups.map(([id,label,status,match]) => {
     const tasks = page.items.filter(task => (id === 'pinned' || !task.pinnedAt) && match(task));
     if (!tasks.length) return '';
     return `<section class="task-list-group" aria-label="${label}" data-task-group="${id}"><h3 class="task-group-heading"><span class="task-state-icon" data-status-tone="${statusTone(status)}" aria-hidden="true">${statusShape(status)}</span>${label}<span class="task-group-count">${tasks.length}</span>${id === 'attention' ? `<span class="task-group-hint">${$t("回答澄清、验收交付或处理中断")}</span>` : ''}</h3>${tasks.map(task => {
       const run = runOfTask(task.id), editable = task.status === 'backlog' && !run;
       const title = `<button class="task-title-link" ${editable ? `data-edit-task="${esc(task.id)}"` : `data-open-task="${esc(task.id)}"`} title="${esc(task.title)}">${esc(task.title)}</button>`;
       const menu = `<button class="small-button" data-task-pin="${esc(task.id)}" data-pinned="${Boolean(task.pinnedAt)}">${task.pinnedAt ? $t("取消置顶") : $t("置顶")}</button>${editable ? `<button class="small-button" data-edit-task="${esc(task.id)}">${$t("编辑")}</button>` : ''}${task.status === 'done' ? `<button class="small-button" data-archive-task="${esc(task.id)}">${$t("归档")}</button>` : ''}${task.deletionBlockedBy === null ? `<button class="small-button danger" data-delete-task="${esc(task.id)}">${$t("删除任务")}</button>` : ''}`;
       const next = task.status === 'backlog' ? `<button class="small-button" data-run-task="${esc(task.id)}">${$t("启动")}</button>` : task.status === 'done' ? `<button class="small-button" data-archive-task="${esc(task.id)}">${$t("归档")}</button>` : run ? `<button class="small-button" data-open-task="${esc(task.id)}">${taskActionLabel(task.status)}</button>` : '';
       const members = (task.memberAgentIds || []).slice(0,5).map(id => task.memberSnapshots?.find(agent => agent.id === id) || (state.catalogReferences?.agents || state.agents || []).find(agent => agent.id === id)).filter(Boolean);
       return `<article class="task-row" data-task-id="${esc(task.id)}"><span class="task-state-icon" data-status-tone="${statusTone(task.status)}" title="${esc(statusText[task.status] || task.status)}" aria-hidden="true">${statusShape(task.status)}</span><div class="task-row-title">${title}<span class="task-workflow">${esc(workflowDisplay(task.workflowSnapshot)?.name || task.workflowTemplateId || '—')}</span></div><div class="task-row-step" data-status-tone="${statusTone(task.status)}">${taskRowStatus(task,run)}</div><div class="task-row-members">${members.map(agent => `<span class="stack-avatar ${esc(roleColor(agent))}" title="${esc(agent.name)}">${esc(initialsOf(agent))}</span>`).join('')}</div><time class="task-row-time" title="${esc(exactTime(task.updatedAt))}">${timeAgo(task.updatedAt)}</time><div class="task-row-actions" data-status-tone="${statusTone(task.status)}">${next}${task.deletionBlockedBy === 'active_inquiries' ? `<span class="task-deletion-notice" title="${$t("请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : ''}${actionMenu(menu,$t("任务更多操作"))}</div></article>`;
     }).join('')}</section>`;
   }).join('')}</div>${paginationMarkup(page,pageKey)}`;
   return;
 }
 $("#tasks-table").innerHTML = `<table class="table task-inventory"><colgroup><col class="col-task" /><col class="col-workflow" /><col class="col-status" /><col class="col-updated" /><col class="col-actions" /></colgroup><thead><tr>
      <th>${$t("任务名称")}</th><th>${$t("工作流@@field")}</th><th>${$t("状态")}</th><th>${archiveView ? $t("归档时间") : $t("更新@@time")}</th><th style="text-align:right">${$t("操作")}</th>
    </tr></thead><tbody>
    ${page.items.map((task) => {
      const run = runOfTask(task.id);
      const editable = task.status === 'backlog' && !run;
      const canDelete = task.deletionBlockedBy === null;
      const openAction = task.status === "backlog"
        ? `<button class="small-button" data-run-task="${task.id}">${$t("启动")}</button>` : "";
      const editAction = editable ? `<button class="small-button" data-edit-task="${task.id}">${$t("编辑")}</button>` : '';
      const deleteAction = canDelete ? `<button class="small-button danger" data-delete-task="${task.id}">${$t("删除任务")}</button>` : "";
      const deletionNotice = task.deletionBlockedBy === "active_inquiries" ? `<span class="task-deletion-notice" title="${$t("请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : "";
      const secondary = archiveView
        ? `<button class="small-button" data-unarchive-task="${task.id}">${$t("恢复任务")}</button>${deleteAction}`
        : `${task.status === "done" ? `<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : ""}${deleteAction}`;
      const nextAction = openAction || (run ? `<button class="small-button" data-open-task="${task.id}">${taskActionLabel(task.status)}</button>` : '');
      const action = `${nextAction}${deletionNotice}${actionMenu(`${editAction}${secondary}`, $t("任务更多操作"))}`;
      return `<tr>
        <td>${run ? `<button class="table-title task-title-link" data-open-task="${task.id}" title="${esc(task.title)}">${esc(task.title)}</button>` : editable ? `<button class="table-title task-title-link" data-edit-task="${task.id}" title="${esc(task.title)}">${esc(task.title)}</button>` : `<span class="table-title">${esc(task.title)}</span>`}</td>
        <td class="task-workflow">${esc(workflowDisplay(task.workflowSnapshot)?.name || task.workflowTemplateId || "—")}</td>
        <td>${pill(task.status)}</td>
        <td class="task-updated" title="${esc(archiveView ? exactTime(task.archivedAt) : exactTime(task.updatedAt))}">${archiveView ? exactTime(task.archivedAt) : timeAgo(task.updatedAt)}</td>
        <td><div class="table-actions">${action}</div></td>
      </tr>`;
    }).join("")}</tbody></table>${paginationMarkup(page, pageKey)}`;
}

/* ---------- 团队 ---------- */
function renderTeams() {
  closeFloatingLists($("#teams-grid"));
  const query = ($("#teams-search")?.value || "").trim().toLocaleLowerCase();
  const rows = state.teams.filter(team => `${team.name} ${team.mission || ""}`.toLocaleLowerCase().includes(query));
  const page = state.directoryPages?.teams || paginate([],1); state.listPages.teams = page.page;
  setTitleCount('teams', page.total);
  $("#teams-grid").innerHTML = page.items.map((team) => `
    <article class="team-directory-row">
      <span class="agent-card-avatar ${roleColor({ color: extensionAvatarColor(team.name) })}" aria-hidden="true">${esc(Array.from(team.name)[0] || '')}</span>
      <div class="team-row-copy"><h3><button type="button" class="team-row-open" title="${esc(team.name)}" data-edit-team="${esc(team.id)}" aria-label="${$t("编辑团队 {0}", [esc(team.name)])}">${esc(team.name)}</button></h3><p title="${esc(team.mission || '')}">${esc(team.mission || $t("（未填写使命）"))}</p></div>
      <div class="team-row-members"><div class="team-member-stack" aria-hidden="true">${team.members.slice(0, 5).map((agent) => `<span class="stack-avatar ${roleColor(agent)}" title="${esc(agent.name)}">${esc(initialsOf(agent))}</span>`).join("")}${team.members.length > 5 ? `<span class="stack-avatar team-member-overflow">+${team.members.length - 5}</span>` : ''}</div><p title="${esc(team.members.map(agent => agent.name).join(', '))}">${esc(team.members.map(agent => agent.name).join(', ') || $t("暂无成员"))}</p></div>
      <span class="team-row-status" data-status="${team.status === 'active' ? 'active' : 'disabled'}">${team.status === 'active' ? $t("启用@@status") : $t("停用@@status")}</span>
      <div class="team-row-actions"><button class="small-button" data-chat-team="${esc(team.id)}">${$t("群聊")}</button>${actionMenu(`<button class="small-button" data-edit-team="${esc(team.id)}">${$t("编辑团队")}</button><button class="small-button" data-new-team-task="${esc(team.id)}"${team.status==='active'?'':` ${$t("disabled title=\"请先启用团队\"")}`}>${$t("用此团队新建任务")}</button><button class="small-button danger" data-delete-team="${esc(team.id)}">${$t("删除团队")}</button>`, $t("团队更多操作"))}</div>
    </article>`).join("") || (query ? `<div class="directory-empty" role="status"><strong>${$t("没有匹配的团队")}</strong>${$t("请调整搜索条件。")}</div>` : `<div class="directory-empty" role="status"><strong>${$t("还没有团队")}</strong>${$t("点击右上角「创建团队」添加。")}</div>`);
  renderListPager("teams", page);
}

/* ---------- 工作流管理 ---------- */
function renderWorkflows() {
  disposeWorkflowGraphs("templates");
  const host = $("#workflows-grid");
  closeFloatingLists(host);
  const query = ($("#workflows-search")?.value || "").trim().toLocaleLowerCase();
  const page = state.directoryPages?.workflows || paginate([],1); state.listPages.workflows = page.page;
  setTitleCount('workflows', page.total);
  host.innerHTML = page.items.map((template) => {
    const referenceCount = template.referenceCount || 0;
    const connections = workflowConnections(template);
    const conditionCount = template.nodes.filter(node => node.type === 'condition').length;
    const usage = $t("{0} 个节点{1}{2}", [template.nodes.length, conditionCount ? ` · ${$t("{0} 个条件", [conditionCount])}` : '', referenceCount ? ` · ${$t("被 {0} 个任务使用", [referenceCount])}` : ` · ${$t("未被使用")}`]);
    const updatedAt = template.updatedAt || template.createdAt;
    const updated = updatedAt ? $t("{0}更新", [new Date(updatedAt).toLocaleDateString(intlLocale(), { month: 'long', day: 'numeric' })]) : $t("未记录更新时间");
    const deleteAction = !referenceCount ? `<button class="small-button danger" data-delete-workflow="${esc(template.id)}">${$t("删除")}</button>` : "";
    return `
    <article class="workflow-directory-card">
      <header><h3><button class="workflow-title-button" title="${esc(template.name)}" data-edit-workflow="${esc(template.id)}" aria-label="${$t("编辑工作流：{0}", [esc(template.name)])}">${esc(template.name)}</button></h3>${template.system ? `<span class="workflow-builtin">${$t("内置")}</span>` : ''}${actionMenu(`<button class="small-button" data-workflow-details="${esc(template.id)}">${$t("查看详情")}</button><button class="small-button" data-edit-workflow="${esc(template.id)}">${$t("编辑")}</button>${deleteAction}`, $t("工作流更多操作"))}</header>
      <p class="workflow-card-description">${esc(template.description || $t("尚未填写说明"))}</p>
      <div class="flow-mini" aria-label="${$t("节点预览；完整分支请查看详情")}">${template.nodes.map((node, index) => `${index ? `<span class="flow-mini-link" data-connected="${connections.some(edge => edge.source === template.nodes[index - 1].id && edge.target === node.id)}" aria-hidden="true"></span>` : ''}<span class="flow-mini-node" data-type="${node.type === 'condition' ? 'condition' : 'process'}" title="${esc(node.title)}">${node.type === 'condition' ? '<span aria-hidden="true">◇ </span>' : ''}${esc(node.title)}</span>`).join('')}</div>
      <footer><span class="workflow-card-usage" aria-label="${esc(usage)}"><span>${$t("{0} 个节点{1}", [template.nodes.length, conditionCount ? ` · ${$t("{0} 个条件", [conditionCount])}` : ''])}</span><span>${referenceCount ? $t("被 {0} 个任务使用", [referenceCount]) : $t("未被使用")}</span></span><time${updatedAt ? ` datetime="${esc(updatedAt)}" title="${esc(exactTime(updatedAt))}"` : ''}>${esc(updated)}</time></footer>
   </article>`;
  }).join("") || (query ? `<div class="directory-empty" role="status"><strong>${$t("没有匹配的工作流")}</strong>${$t("请调整搜索条件。")}</div>` : `<div class="directory-empty" role="status"><strong>${$t("还没有工作流")}</strong>${$t("创建一个工作流，再把它用于新任务。")}</div>`);
  renderListPager("workflows", page);
}

function workflowDetails(template, { frozen = false } = {}) {
  openModal(`<h2>${esc(template.name)}</h2><p class="modal-intro">${esc(template.description || $t("工作流定义团队的职责与预期交接；项目经理根据实际交付推进协作。"))}</p>
    ${frozen ? `<p class="field-hint">${$t("本任务创建时的工作流快照 · 只读")}</p>` : workflowDiagramCanvas("details", template.id, $t("职责交接总览"), "workflow-template-viewport")}
    <div class="workflow-detail-body"><nav class="workflow-detail-nav" aria-label="${$t("工作流节点")}">${template.nodes.map((node, index) => `<button type="button" data-detail-node="${esc(node.id)}"><span>${String(index + 1).padStart(2, "0")}</span><div><strong>${esc(node.title)}</strong></div></button>`).join("")}</nav><section id="workflow-node-detail" aria-live="polite"></section></div>
    <div class="form-actions"><button class="ghost-button" data-close-modal>${$t("关闭")}</button>${frozen ? "" : `<button class="primary-button" data-edit-workflow="${esc(template.id)}">${$t("编辑工作流")}</button>`}</div>`);
  const content = $("#modal-content");
  content.closest(".modal")?.classList.add("workflow-detail-modal");
  const showNode = (id) => {
    const node = template.nodes.find((item) => item.id === id);
    if (!node) return;
    content.querySelectorAll("[data-detail-node]").forEach((button) => button.setAttribute("aria-current", String(button.dataset.detailNode === id)));
    const outgoing=workflowConnections(template).filter(edge=>edge.source===node.id);
    const names = (ids) => (ids || []).map((value) => template.nodes.find((item) => item.id === value)?.title || value).join("、");
    $("#workflow-node-detail").innerHTML = `<h3>${esc(node.title)}</h3><dl>
      <dt>${$t("节点类型")}</dt><dd>${node.type==='condition'?$t("条件节点"):$t("流程节点")}</dd><dt>${$t("节点说明")}</dt><dd>${esc(node.description || $t("未填写"))}</dd><dt>${$t("人员需求")}</dt><dd>${esc(node.staffingGuidance || node.ownerRole || $t("根据交付定义选择"))}</dd>
      <dt>${$t("职责与交付目标")}</dt><dd>${esc(node.deliverable || $t("尚未填写交付目标，请编辑补充。"))}</dd>
      <dt>${$t("前置交接")}</dt><dd>${esc(names(node.dependsOn) || $t("起始职责，无前置依赖"))}</dd>
      <dt>${$t("接收上下文")}</dt><dd>${esc(names(node.handoffFrom?.length ? node.handoffFrom : node.dependsOn) || $t("任务需求与团队共享上下文"))}</dd>
      <dt>${$t("工作目录")}</dt><dd class="path-mono">${esc((node.artifactPaths || []).join("\n") || $t("按节点交付要求组织文件"))}</dd>
      <dt>${node.type==='condition'?$t("条件分支"):$t("后续协作")}</dt><dd>${outgoing.length ? outgoing.map(edge=>`<div class="workflow-detail-handoff"><strong>${esc(names([edge.target]))}</strong>${edge.condition ? `<p>${$t("条件：{0}", [esc(edge.condition)])}</p>` : ''}${edge.description ? `<p>${esc(edge.description)}</p>` : ''}</div>`).join('') : $t("由项目经理安排下一步")}</dd></dl>
      <p class="field-hint">${$t("接收方依据自己的目标检查交接是否充分；有疑问可咨询任意相关成员，必要时向人类澄清。箭头不是不可回退的状态锁。")}</p>`;
  };
  content.querySelectorAll("[data-detail-node]").forEach((button) => button.addEventListener("click", () => showNode(button.dataset.detailNode)));
  showNode(template.nodes[0]?.id);
  if (!frozen) mountWorkflowDiagram("details", template.id, template);
}

/* ---------- 数字员工 ---------- */
function renderAgents() {
  closeFloatingLists($("#agents-grid"));
  const header=$('#agents-header-actions');
  if(header && !header.querySelector('.employee-layout-switch'))header.insertAdjacentHTML('afterbegin',`<div class="employee-layout-switch" role="group" aria-label="${$t("员工展示方式")}"><button type="button" class="small-button" data-employee-layout="grid" aria-label="${$t("卡片视图")}" title="${$t("卡片视图")}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></button><button type="button" class="small-button" data-employee-layout="list" aria-label="${$t("列表视图")}" title="${$t("列表视图")}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8 5h13M8 12h13M8 19h13M3 5h1m-1 7h1m-1 7h1"/></svg></button></div>`);
  header?.querySelectorAll('[data-employee-layout]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.employeeLayout===(state.employeeLayout || 'grid'))));
  $('#agents-grid').classList.toggle('employee-list-layout',state.employeeLayout==='list');
  const toolbar=$('#agents-view .directory-toolbar');
  if(toolbar && !toolbar.querySelector('.employee-directory-summary'))toolbar.insertAdjacentHTML('beforeend','<span class="employee-directory-summary"></span>');
  if(toolbar){const employees=state.catalogReferences?.agents;toolbar.querySelector('.employee-directory-summary').textContent=employees?$t("{0} 位可用 · {1} 位已停用", [employees.filter(agent=>agent.status==='active').length, employees.filter(agent=>agent.status==='inactive').length]):'';}
  const query = ($("#agents-search").value || "").trim().toLowerCase();
  const roleSelect = $("#agents-role-filter"), selectedRole = roleSelect.value;
  roleSelect.innerHTML = `<option value="">${$t("全部角色")}</option>${state.roles.map(role=>`<option value="${esc(role.id)}">${esc(role.name)}</option>`).join('')}`;
  roleSelect.value = state.roles.some(role=>role.id===selectedRole) ? selectedRole : '';
  const filtered = state.agents.filter(agent => (!roleSelect.value || agent.roleIds?.includes(roleSelect.value)) && `${agent.name} ${agent.description || ""} ${(agent.capabilities || []).join(" ")}`.toLowerCase().includes(query));
  const page = state.directoryPages?.agents || paginate([],1); state.listPages.agents = page.page;
  setTitleCount('agents', page.total);
  const cardIcon = paths => `<svg class="employee-card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const listHead = state.employeeLayout === 'list' ? `<div class="employee-list-head" aria-hidden="true"><span></span><span>${$t("姓名")}</span><span>${$t("角色")}</span><span>${$t("运行时")}</span><span>${$t("状态")}</span><span>${$t("操作")}</span></div>` : '';
  $("#agents-grid").innerHTML = listHead + page.items.map((agent) => {
    const roles = (agent.roleIds || []).map(id => state.roles.find(role => role.id === id)?.name || $t("（角色不存在）")).join("、");
    const runtime = `${providerLabel(agent)}${agent.runtime?.model ? " · " + agent.runtime.model : ""}${agent.runtime?.profile ? " · profile: " + agent.runtime.profile : ""}`;
    const pluginCount = new Set([...(agent.runtime?.extensionSelection?.pluginIds || []), ...(agent.inheritedExtensionSelection?.pluginIds || [])]).size;
    const mcpCount = new Set([...(agent.runtime?.extensionSelection?.mcpIds || []), ...(agent.inheritedExtensionSelection?.mcpIds || [])]).size;
    return `
    <div class="agent-card employee-card${agent.status === 'active' ? '' : ' is-disabled'}">
      <div class="agent-card-top">
        <div class="agent-card-avatar ${roleColor(agent)}">${esc(initialsOf(agent))}</div>
        <div class="agent-card-identity"><h3><button class="text-action" data-agent-detail="${agent.id}" title="${esc(agent.name)}">${esc(agent.name)}</button></h3><div class="role" title="${esc(roles || $t("未绑定角色"))}">${roles ? $t("角色：{0}", [esc(roles)]) : $t("未绑定角色")}</div></div>
        <div class="employee-card-badges">${agent.status === "active" ? "" : `<span class="agent-status" data-status="inactive">${$t("已停用")}</span>`}</div>
      </div>
      <p title="${esc([agent.description, ...(agent.capabilities || [])].filter(Boolean).join('\n'))}">${esc(agent.description || $t("（未填写简介）"))}</p>
      <div class="employee-card-footer">
        <div class="agent-runtime employee-runtime-summary"><span title="${esc(runtime)}">${cardIcon('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>')}<span>${esc(runtime)}</span></span>${pluginCount ? `<span title="${$t("插件 {0}", [pluginCount])}" aria-label="${$t("插件 {0}", [pluginCount])}">${cardIcon('<path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8m6 9v4"/>')}${pluginCount}</span>` : ''}${mcpCount ? `<span title="MCP ${mcpCount}" aria-label="MCP ${mcpCount}">${cardIcon('<circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><path d="M9 6h6M7.5 9l3 6m6-6-3 6"/>')}${mcpCount}</span>` : ''}</div>
        <div class="directory-card-actions">${agent.status==='active'?`<button class="small-button primary" data-chat-agent="${agent.id}">${$t("{0}对话", [cardIcon('<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/>')])}</button>`:`<button class="small-button primary" data-agent-status="${esc(agent.id)}" data-status="active">${$t("启用")}</button>`}${actionMenu(`<button class="small-button" data-edit-agent="${agent.id}">${$t("编辑")}</button><button class="small-button" data-clone-agent="${agent.id}">${$t("复制为新员工")}</button><button class="small-button" data-agent-status="${esc(agent.id)}" data-status="${agent.status==='active'?'inactive':'active'}">${agent.status==='active'?$t("停用"):$t("启用")}</button><button class="small-button danger" data-delete-agent="${agent.id}">${$t("删除")}</button>`, $t("员工更多操作"))}</div>
      </div>
    </div>`;
  }).join("") || (query || roleSelect.value ? `<div class="directory-empty" role="status"><strong>${$t("没有匹配的数字员工")}</strong>${$t("请调整搜索条件。")}</div>` : `<div class="directory-empty" role="status"><strong>${$t("还没有数字员工")}</strong>${$t("点击右上角「创建数字员工」添加。")}</div>`);
  renderListPager("agents", page);
}

/* ---------- 角色 ---------- */
function renderRoles() {
  const query = ($("#roles-search").value || "").trim().toLowerCase();
  const filtered = state.roles.filter(role => `${role.name} ${role.prompt || ""}`.toLowerCase().includes(query));
  const page = state.directoryPages?.roles || paginate([],1); state.listPages.roles = page.page;
  setTitleCount('roles', page.total);
  $("#roles-grid").innerHTML = page.items.map(role => {
    const employees = (state.catalogReferences?.agents || []).filter(agent=>agent.roleIds?.includes(role.id));
    const timestamp = role.updatedAt || role.createdAt;
    return `<article class="role-directory-row"><button type="button" class="role-row-open" data-edit-role="${esc(role.id)}" aria-label="${$t("编辑角色 {0}", [esc(role.name)])}">
      <span class="agent-card-avatar color-system" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M6 16v-1a3 3 0 0 1 6 0v1m3-7h3m-3 4h3"/></svg></span>
      <span class="agent-card-identity" title="${esc(role.name)}"><strong>${esc(role.name)}</strong></span>
      <span class="role-row-prompt" title="${esc(role.prompt)}">${esc(role.prompt)}</span>
      <span class="directory-avatar-stack" aria-label="${esc(employees.length ? $t("绑定员工：{0}", [employees.map(agent=>agent.name).join('、')]) : $t("未绑定员工"))}">${employees.slice(0,5).map(agent=>`<span class="agent-card-avatar ${esc(roleColor(agent))}" title="${esc(agent.name)}">${esc(initialsOf(agent))}</span>`).join('')}${employees.length>5?`<span class="directory-avatar-overflow">+${employees.length-5}</span>`:''}</span>
      <time title="${esc((role.updatedAt?`${$t("更新于")} `:`${$t("创建于")} `)+exactTime(timestamp))}">${timestamp ? timeAgo(timestamp) : '—'}</time>
    </button>${actionMenu(`<button class="small-button" data-edit-role="${esc(role.id)}">${$t("编辑")}</button><button class="small-button" data-clone-role="${esc(role.id)}">${$t("复制角色")}</button><button class="small-button danger" data-delete-role="${esc(role.id)}">${$t("删除")}</button>`, $t("角色更多操作"))}</article>`;
  }).join("");
  $("#roles-grid").hidden = !page.items.length;
  $("#roles-empty").hidden = Boolean(page.items.length);
  $("#roles-empty").innerHTML = query ? `<strong>${$t("没有匹配的角色")}</strong>${$t("请调整搜索条件。")}` : `<strong>${$t("还没有角色")}</strong>${$t("创建角色后，可在员工中绑定。")}`;
  renderListPager("roles", page);
}

function roleModal(existing = null, {draft = null} = {}) {
  const initial=existing || draft;
  const employees=(state.catalogReferences?.agents || []).filter(agent=>agent.roleIds?.includes(existing?.id));
  openModal(`
    <header class="directory-detail-header"><h2>${existing ? $t("编辑角色") : $t("创建角色")}</h2><button type="button" class="ghost-button" data-close-modal aria-label="${$t("关闭角色编辑")}">×</button></header>
    <form id="role-form" novalidate>
      <div class="form-field full"><label>${$t("名称")} <b>*</b></label><input name="name" maxlength="80" value="${esc(initial?.name || "")}" placeholder="${$t("例如：事实核查员")}" /><div class="field-error"></div></div>
      <div class="form-field full"><label>${$t("共用系统提示词")} <b>*</b> <span class="role-prompt-count" aria-live="polite"></span></label><textarea name="prompt" rows="12" placeholder="${$t("绑定此角色的员工，在沟通与任务执行中都会把这段文字并入应用系统指令")}">${esc(initial?.prompt || "")}</textarea><div class="field-error"></div></div>
      <div id="role-market-selection"></div>
      <section class="role-usage-note"><strong><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 10v6m0-9v.01"/></svg>${employees.length ? $t("{0} 位员工绑定此角色", [employees.length]) : $t("尚无员工绑定此角色")}</strong>${employees.length?`<div class="directory-person-chips">${employees.map(agent=>`<span><span class="agent-card-avatar ${esc(roleColor(agent))}">${esc(initialsOf(agent))}</span>${esc(agent.name)}</span>`).join('')}</div>`:''}<p>${$t("员工继承角色的提示词、插件和 MCP。修改只影响新任务与后续沟通，已冻结的任务记录保持不变。")}</p></section>
      <div class="form-actions">
        ${existing?`<button type="button" class="ghost-button danger role-delete" data-delete-role="${esc(existing.id)}">${$t("删除角色")}</button>`:''}
        <button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>
        <button type="submit" class="primary-button">${existing ? $t("保存修改") : $t("创建角色")}</button>
      </div>
    </form>`, {drawer:true});
  const form = $("#role-form");
  form.closest('.modal').classList.add('role-config-modal','detail-drawer');
  const updateCount=()=>{form.querySelector('.role-prompt-count').textContent=$t("{0} 字", [Array.from(form.prompt.value).length]);};
  form.prompt.addEventListener('input',updateCount);updateCount();
  const extensions=marketplaceUI.select($("#role-market-selection"),initial || {},null);
  form.querySelectorAll(".form-field").forEach((field, index) => {
    const input = field.querySelector("input,textarea"), label = field.querySelector("label");
    if (input && label && !label.htmlFor) { input.id ||= `role-field-${index}`; label.htmlFor = input.id; }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearInvalid(form);
    let valid = true;
    if (!form.name.value.trim()) { setInvalid(form.name, $t("请填写角色名称。")); valid = false; }
    if (!form.prompt.value.trim()) { setInvalid(form.prompt, $t("请填写共用系统提示词。")); valid = false; }
    if (!valid) return;
    try {
      await api(existing ? `/api/roles/${existing.id}` : "/api/roles", { method: existing ? "PUT" : "POST", body: JSON.stringify({ name: form.name.value, prompt: form.prompt.value, extensionSelection:extensions.value() }) });
      closeModal();
      toast(existing ? $t("角色「{0}」已更新。", [form.name.value.trim()]) : $t("角色「{0}」已创建。", [form.name.value.trim()]));
      await refresh();
    } catch (error) { toast(error.message, true); }
  });
}

const newRoleModal = () => roleModal();

/* ---------- 创建弹窗 ---------- */
const pathList = (value) => String(value || "").split("\n").map((item) => item.trim()).filter(Boolean);

async function newTaskModal({ automation = false, existing = null, teamId = null, draft = null } = {}) {
  openModal(`<h2>${automation?$t("读取自动化配置"):$t("读取任务配置")}</h2><div data-task-catalog-loading class="directory-empty is-loading" role="status" aria-busy="true"><strong>${$t("正在读取成员与工作流")}</strong>${$t("读取完成后可继续编辑。")}</div><div class="form-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button></div>`);
  const loading=$('[data-task-catalog-loading]');
  let catalog;
  try {catalog=await loadCatalogReferences();}
  catch(error){if(loading.isConnected){loading.classList.remove('is-loading');loading.setAttribute('role','alert');loading.setAttribute('aria-busy','false');loading.innerHTML=`<strong>${$t("配置读取失败")}</strong>${esc(error.message)}<button type="button" class="small-button" data-retry-task-catalog>${$t("重试")}</button>`;loading.querySelector('[data-retry-task-catalog]').onclick=()=>newTaskModal({automation,existing,teamId,draft});}return;}
  if(!loading.isConnected)return;
  const source = existing || draft;
  if (!catalog.agents.some(agent => agent.status === "active")) { closeModal();toast($t("请先创建或启用数字员工。"), true); return; }
  openModal(`
    <h2>${automation ? existing ? $t("编辑自动化") : $t("新建自动化") : existing ? $t("编辑任务草稿") : $t("新建任务")}</h2>
    <form id="task-form" novalidate>
      <div class="form-field task-title-field"><label for="task-title">${automation ? $t("自动化名称") : $t("任务标题")} <b>*</b></label>
        <input id="task-title" name="title" placeholder="${$t("例如：订单结算页重构")}" /><div class="field-error"></div></div>
      <div class="form-field task-description-field"><label for="task-objective">${$t("内容描述")} <b>*</b></label>
        <textarea id="task-objective" name="objective" rows="6" placeholder="${$t("描述要完成的事、背景和要求…")}"></textarea><div class="field-error"></div></div>
      <details class="task-acceptance"><summary>${$t("验收标准（选填）")}</summary>
        <div class="form-field"><label for="task-acceptance">${$t("验收标准（每行一条）")}</label>
          <textarea id="task-acceptance" name="acceptanceCriteria" rows="3" placeholder="${$t("每行填写一条，可留空")}"></textarea><div class="field-error"></div></div>
      </details>
      ${automation ? `<section class="automation-schedule-fields" aria-labelledby="automation-schedule-title"><h3 id="automation-schedule-title">${$t("执行计划")}</h3><div class="form-field"><label for="automation-cron">${$t("Cron · 分 时 日 月 周")} <b>*</b></label><input id="automation-cron" name="cron" value="${esc(source?.cron || '0 9 * * 1-5')}" placeholder="0 9 * * 1-5"><div class="field-error"></div></div></section>` : ''}
        <div class="form-grid task-selectors">
          <div class="form-field"><div id="task-members-picker"></div><div class="field-error"></div></div>
          <div class="form-field"><label for="task-workflow">${$t("流程模板（选填）")}</label>
            <select id="task-workflow" name="workflowTemplateId"><option value="">${$t("默认协作")}</option>${source?.workflowTemplateId && !catalog.workflowTemplates.some(template=>template.id===source.workflowTemplateId) ? `<option value="${esc(source.workflowTemplateId)}">${$t("{0}（已删除，请重新选择）", [esc(source.workflowSnapshot?.name || $t("原流程模板"))])}</option>` : ''}${catalog.workflowTemplates.map((template) => `<option value="${template.id}">${esc(template.name)}</option>`).join("")}</select></div>
        </div>
        ${automation ? '' : `<small class="task-workspace-hint">${$t("系统工作根目录 {0}/tasks/任务ID/RunID", [esc(state.settings?.workspaceRoot || "/tmp/Baton")])}</small>`}
      <div class="form-actions task-form-footer">${automation ? `<span class="automation-create-note">${existing ? existing.enabled ? $t("已启用") : $t("已停用") : $t("创建后默认启用")}</span>` : ''}
        <div class="task-submit-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>${automation && !existing ? `<button type="submit" class="ghost-button" value="disabled">${$t("保存为停用")}</button>` : !automation ? `<button type="submit" class="secondary-button" value="draft">${existing ? $t("保存修改") : $t("保存草稿")}</button>` : ''}<button type="submit" class="primary-button" value="start">${automation ? existing ? $t("保存修改") : $t("创建并启用") : $t("保存并开始")}</button></div>
      </div>
    </form>`);
  $("#modal-content").closest(".modal").classList.add("task-create-modal");
  if(automation) $("#modal-content").closest(".modal").classList.add("automation-create-modal");
  const form = $("#task-form");
  const candidates = catalog.agents.filter(agent => agent.status === "active");
  const savedMembers = [...(source?.memberSnapshots || []),source?.managerSnapshot].filter(Boolean);
  const unavailable = (source?.memberAgentIds || []).filter(id=>!candidates.some(agent=>agent.id===id)).map(id=>({...catalog.agents.find(agent=>agent.id===id) || savedMembers.find(agent=>agent.id===id) || {id,name:$t("已删除员工 {0}", [id.slice(0,8)])},status:'inactive'}));
  const teams = catalog.teams.filter(team => team.status === "active").map(team => ({ ...team, description: $t("{0} 位员工 · 团队", [team.memberAgentIds.length]), selectionKind: "team" }));
  const expandMembers = item => item.selectionKind === 'team' ? item.memberAgentIds.filter(value => candidates.some(agent => agent.id === value)) : [item.id];
  const presetTeam = teamId ? teams.find(team => team.id === teamId) : null;
  let selectedMembers = source?.memberAgentIds || (presetTeam ? expandMembers(presetTeam) : []);
  const memberSelection = createEmployeeMultiSelect($('#task-members-picker'), { selectedIds:selectedMembers, managerId:source?.managerAgentId || null, onManagerChange:()=>clearInvalidField($('#task-members')), id: 'task-members', label:$t("任务成员 *"), placeholder:$t("添加团队或数字员工"), esc, items:[...teams,...candidates,...unavailable], available:item=>item.selectionKind==='team'||item.status==='active', hideUnavailable:true, unavailableLabel:$t("不可用"), detail:item=>`<small>${esc(item.description || $t("数字员工@@item"))}</small>`, expand:expandMembers, onChange:values=>{selectedMembers=values;clearInvalidField($('#task-members'));} });
  if (source) { form.elements.title.value=source.title; form.elements.objective.value=source.objective; form.elements.acceptanceCriteria.value=source.acceptanceCriteria.join("\n"); form.elements.workflowTemplateId.value=source.workflowTemplateId || ""; }
  if (source?.acceptanceCriteria?.length) form.querySelector('.task-acceptance').open = true;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (form.dataset.saving) return;
    clearInvalid(form);
    let valid = true;
    if (!form.title.value.trim()) { setInvalid(form.title, $t("请填写任务标题。")); valid = false; }
    if (!form.objective.value.trim()) { setInvalid(form.objective, $t("请描述任务目标、范围或关键约束。")); valid = false; }
    const acceptanceCriteria = form.elements.acceptanceCriteria.value.split(/\r?\n/).map((criterion) => criterion.trim()).filter(Boolean);
    const criteriaError = acceptanceCriteria.length > 20 ? $t("验收标准最多 20 条。") : acceptanceCriteria.some((criterion) => criterion.length > 500) ? $t("每条验收标准不能超过 500 字符。") : "";
    if (criteriaError) { form.querySelector(".task-acceptance").open = true; setInvalid(form.elements.acceptanceCriteria, criteriaError); valid = false; }

    const memberAgentIds = memberSelection.value();
    if (!memberAgentIds.length) { setInvalid($('#task-members'), $t("请至少选择一位员工。")); valid = false; }
    else if (memberAgentIds.some(id=>!candidates.some(agent=>agent.id===id))) { setInvalid($('#task-members'), $t("已选成员不可用，请移除后重新选择。")); valid = false; }
    else if (!memberSelection.managerId()) { setInvalid($('#task-members'), $t("点击已选员工，指定一位本次经理。")); valid = false; }
    if (!valid) return;
    form.dataset.saving="true"; form.querySelectorAll('[type="submit"]').forEach(button=>button.disabled=true);
    try {
      const data = new FormData(form);
      const input = Object.fromEntries(data);
      input.memberAgentIds = memberAgentIds;
      input.managerAgentId = memberSelection.managerId();
      input.acceptanceCriteria = acceptanceCriteria;
      if (automation) {
        input.enabled=existing ? existing.enabled : event.submitter?.value !== 'disabled';
        await api(existing ? `/api/automations/${existing.id}` : '/api/automations',{method:existing?'PUT':'POST',body:JSON.stringify(input)});
        closeModal(); toast(existing?$t("自动化已保存。"):$t("自动化已创建。")); await automationUI.refresh(); return;
      }
      const created = await api(existing ? `/api/tasks/${existing.id}` : '/api/tasks', { method: existing ? 'PUT' : 'POST', body: JSON.stringify(input) });
      closeModal();
      if (event.submitter?.value !== "start") {
        // Saving a Task does not create a Run; keep the saved draft visible
        // even when the list previously had a search or status filter.
        state.tasks = [created.task, ...state.tasks.filter(task => task.id !== created.task.id)];
        state.taskChip = "all";
        state.taskSearch = { name: "", status: "all", workflow: "all" };
        state.listPages.tasks = 1;
        $("#task-search-form")?.remove();
        setView("tasks", { taskArchiveView: false });
        toast(existing ? $t("草稿修改已保存。") : $t("草稿已保存，点击启动开始执行。"));
        await refresh({ quiet: true });
        return;
      }
      await runTask(created.task.id, { taskCreated: !existing, taskUpdated: Boolean(existing) });
    } catch (error) { toast(error.message, true); } finally { delete form.dataset.saving; form.querySelectorAll('[type="submit"]').forEach(button=>button.disabled=false); }
  });
}

function workflowModal(template = null) {
  openModal(`<form id="workflow-form" novalidate><header class="workflow-editor-topbar"><button type="button" class="ghost-button workflow-back" data-close-modal aria-label="${$t("返回工作流")}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button><h2 class="workflow-editor-heading" aria-label="${template ? $t("编辑工作流") : $t("新建工作流")}"><input id="workflow-name" name="workflowName" aria-label="${$t("工作流名称")}" aria-required="true" value="${esc(template?.name || '')}" placeholder="${$t("新建工作流")}" /></h2><span class="workflow-save-state" role="status">${template?$t("已保存"):$t("新工作流")}</span><div class="workflow-editor-top-actions"><button type="button" class="ghost-button" data-flow-action="preview" aria-pressed="false">${$t("文本预览")}</button><button type="button" class="small-button" data-close-modal>${$t("放弃")}</button><button type="submit" class="primary-button" aria-label="${template ? $t("保存工作流") : $t("创建工作流")}">${$t("保存")} <kbd>⌘S</kbd></button></div></header><div id="workflow-canvas-editor"></div></form>`);
  const form = $('#workflow-form');
  form.closest('.modal').classList.add('workflow-editor-modal');
  form.closest('.modal').toggleAttribute('data-native-chrome', Boolean(window.batonDesktop));
  const editor = createWorkflowEditor($('#workflow-canvas-editor'), {workflow:template || {},loadVendor,esc,nameInput:$('#workflow-name'),onChange:dirty=>{const status=form.querySelector('.workflow-save-state');status.textContent=dirty?$t("有未保存的更改"):template?$t("已保存"):$t("新工作流");status.classList.toggle('is-dirty',dirty);}});
  form.querySelector('[data-flow-action=preview]').onclick = () => editor.togglePreview();
  form.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); form.requestSubmit(form.querySelector('[type=submit]')); } });
  session.modalCancel = () => editor.dispose();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button=form.querySelector('[type=submit]'), errorBox=form.querySelector('.workflow-editor-error');
    if(button.disabled)return;
    let payload;
    try {payload=editor.value();if(!payload.name)throw new Error($t("请填写工作流名称。"));if(!payload.nodes.length)throw new Error($t("请添加至少一个节点。"));if(payload.nodes.some(node=>!node.title.trim()))throw new Error($t("请填写节点名称。"));}
    catch(error){errorBox.textContent=error.message;errorBox.hidden=false;return;}
    button.disabled=true;
    try {
      await api(template ? `/api/workflow-templates/${template.id}` : '/api/workflow-templates', {method:template?'PUT':'POST',body:JSON.stringify(payload)});
      if(form.isConnected)closeModal();
      toast(template?$t("工作流已更新，新任务使用此版本。"):$t("工作流已创建。"));await refresh();
    }catch(error){if(form.isConnected){errorBox.textContent=error.message;errorBox.hidden=false;}}
    finally{if(form.isConnected)button.disabled=false;}
  });
}

async function agentModal(existing = null, {draft = null} = {}) {
  let profiles, roles;
  try { [profiles, roles] = await Promise.all([api('/api/settings/runtime-profiles').then(result => result.profiles), api('/api/roles').then(result => result.roles)]); }
  catch (error) { toast($t("配置读取失败：{0}", [error.message]), true); return; }
  if (!profiles.length) { toast($t("Runtime 配置不可用，请在设置中检查。"), true); return; }
  const initial=existing || draft;
  const runtime = initial?.runtime || {};

  openModal(`
    <h2>${existing ? $t("编辑数字员工") : $t("创建数字员工")}</h2>
    <p class="modal-intro">${$t("数字员工可加入团队并承担工作流节点；修改仅影响后续新任务和沟通。")}</p>
    <form id="agent-form" novalidate>
      <div class="employee-identity-row"><div class="form-field"><label>${$t("名称")} <b>*</b></label><input name="name" value="${esc(initial?.name || "")}" placeholder="${$t("例如：周航")}" /><div class="field-error"></div></div><fieldset class="employee-status-choice"><legend>${$t("状态")}</legend><label class="directory-enabled-control"><input type="checkbox" data-enabled-toggle ${!initial || initial.status==='active'?'checked':''}>${$t("可用")}</label><input type="hidden" name="status" value="${initial?.status==='inactive'?'inactive':'active'}"></fieldset></div>
      <div class="employee-properties-row"><div class="form-field"><label for="employee-runtime-profile">${$t("Runtime 配置")} <b>*</b></label><select id="employee-runtime-profile" name="runtimeProfileId">${profiles.map(item => `<option value="${esc(item.id)}" ${!item.enabled && item.id !== runtime.profileId ? 'disabled' : ''} ${item.id === runtime.profileId ? 'selected' : ''}>${runtimeLabel(item.provider)}${item.enabled ? '' : $t("（已停用）")}</option>`).join('')}</select></div></div>
      <p class="field-hint">${$t("Runtime 在设置中管理和测试；停用不改写冻结任务与沟通。插件和 MCP 按员工独立选择。")}</p>
      <div class="form-field full" id="employee-role-selection"></div>
      <div class="form-field full"><label>${$t("系统提示词（职责与协作边界）")}</label><textarea name="systemPrompt" rows="8">${esc(initial?.systemPrompt || "")}</textarea></div>
      <div class="form-field full"><label>${$t("简介")}</label><textarea name="description" placeholder="${$t("擅长什么、能解决哪些问题、何时应咨询这位员工")}">${esc(initial?.description || "")}</textarea></div>
      <div class="form-field full"><label>${$t("能力标签（每行一条）")}</label><textarea name="capabilities" rows="3">${esc((initial?.capabilities || []).join("\n"))}</textarea></div>
      <div class="form-field full" id="employee-market-selection"></div>
      <div class="form-actions">
        <button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>
        <button type="submit" class="primary-button">${existing ? $t("保存修改") : $t("创建数字员工")}</button>
      </div>
    </form>`);
  const roleSelection=createEmployeeMultiSelect($('#employee-role-selection'),{id:'employee-role',label:$t("绑定角色（可多选）"),placeholder:$t("搜索并添加角色"),esc,items:roles,selectedIds:initial?.roleIds || [],detail:role=>`<small>${esc(role.id)}</small>`});
  const form = $("#agent-form");
  form.querySelector('[data-enabled-toggle]').onchange=event=>{form.elements.status.value=event.target.checked?'active':'inactive';};
  const capabilityField=form.capabilities.closest('.form-field'),capabilityInput=document.createElement('input'),capabilityPicker=document.createElement('div');
  capabilityPicker.className='employee-capability-picker';capabilityInput.id='employee-capability-input';capabilityInput.placeholder=$t("输入后回车添加");capabilityInput.setAttribute('aria-label',$t("添加能力标签"));form.capabilities.hidden=true;capabilityField.querySelector('label').htmlFor=capabilityInput.id;capabilityField.querySelector('label').textContent=$t("能力标签");capabilityField.append(capabilityPicker);
  const renderCapabilities=()=>{capabilityPicker.innerHTML=form.capabilities.value.split(/\r?\n/).filter(Boolean).map((value,index)=>`<span>${esc(value)}<button type="button" data-remove-capability="${index}" aria-label="${$t("移除能力 {0}", [esc(value)])}">×</button></span>`).join('');capabilityPicker.append(capabilityInput);};
  const addCapability=()=>{const value=capabilityInput.value.trim();if(value){const values=form.capabilities.value.split(/\r?\n/).filter(Boolean);if(!values.includes(value))values.push(value);form.capabilities.value=values.join('\n');capabilityInput.value='';renderCapabilities();}};
  capabilityInput.onkeydown=event=>{if(event.key==='Enter' && !event.isComposing){event.preventDefault();addCapability();}};
  capabilityPicker.onclick=event=>{const button=event.target.closest('[data-remove-capability]');if(button){const values=form.capabilities.value.split(/\r?\n/).filter(Boolean);values.splice(Number(button.dataset.removeCapability),1);form.capabilities.value=values.join('\n');renderCapabilities();capabilityInput.focus();}};form.addEventListener('submit',addCapability,true);renderCapabilities();
  const body=form.querySelector('.modal-scroll'),main=document.createElement('div');main.className='employee-edit-main';
  const sections=[['identity',$t("基本信息"),[form.querySelector('.employee-identity-row'),form.description.closest('.form-field'),form.capabilities.closest('.form-field')]],['responsibility',$t("职责与提示词"),[form.querySelector('#employee-role-selection'),form.systemPrompt.closest('.form-field')]],['runtime',$t("运行配置"),[form.querySelector('.employee-properties-row'),form.querySelector('.employee-properties-row + .field-hint')]],['tools',$t("工具"),[form.querySelector('#employee-market-selection')]]];
  for(const [id,label,nodes] of sections){const section=document.createElement('section');section.id='employee-section-'+id;section.innerHTML=`<h3 class="employee-section-title">${label}</h3>`;nodes.forEach(node=>section.append(node));main.append(section);}
  const nav=document.createElement('nav');nav.className='employee-section-nav';nav.setAttribute('aria-label',$t("员工配置分区"));nav.innerHTML=sections.map(([id,label],index)=>`<button type="button" class="text-action" data-form-section="employee-section-${id}" aria-current="${index===0?'location':'false'}">${label}</button>`).join('');
  body.classList.add('employee-edit-layout');body.append(nav,main);
  nav.onclick=event=>{const button=event.target.closest('[data-form-section]');if(button){document.getElementById(button.dataset.formSection)?.scrollIntoView({block:'start',behavior:'instant'});nav.querySelectorAll('button').forEach(item=>item.setAttribute('aria-current',item===button?'location':'false'));}};
  main.onscroll=()=>{const current=[...main.children].reverse().find(section=>section.offsetTop<=main.scrollTop+main.offsetTop+24) || main.firstElementChild;nav.querySelectorAll('button').forEach(button=>button.setAttribute('aria-current',button.dataset.formSection===current.id?'location':'false'));};
  form.closest(".modal").classList.add("employee-config-modal");
  form.querySelectorAll(".form-field").forEach((field, index) => {
    const input = field.querySelector("input,textarea,select"), label = field.querySelector("label");
    if (input && label && !label.htmlFor) { input.id ||= `employee-field-${index}`; label.htmlFor = input.id; }
  });
  let provider = profiles.find(item => item.id === form.elements.runtimeProfileId.value).provider;
  const runtimeSummary=document.createElement('dl');runtimeSummary.className='employee-runtime-details';form.querySelector('.employee-properties-row').after(runtimeSummary);
  const showRuntimeSummary=()=>{const profile=profiles.find(item=>item.id===form.elements.runtimeProfileId.value);runtimeSummary.innerHTML=`<dt>${$t("模型")}</dt><dd>${esc(profile.model || $t("CLI 默认模型"))}</dd><dt>${$t("思考等级")}</dt><dd>${esc(profile.effort || $t("默认"))}</dd>`;};showRuntimeSummary();
  const selection = marketplaceUI.select($("#employee-market-selection"), runtime, provider);
  form.elements.runtimeProfileId.addEventListener("change", () => {
    provider = profiles.find(item => item.id === form.elements.runtimeProfileId.value).provider;
    showRuntimeSummary();
    selection.provider(provider);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearInvalid(form);
    let extensionSelection;
    try { extensionSelection = selection.value(); } catch (error) { toast(error.message, true); return; }
    let valid = true;
    if (!form.name.value.trim()) { setInvalid(form.name, $t("请填写名称。")); valid = false; }


    if (!valid) return;
    const data = new FormData(form);
    const input = Object.fromEntries(data);
    input.capabilities = String(data.get("capabilities") || "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if(draft?.kind)input.kind=draft.kind;
    input.roleIds = roleSelection.value();
    input.runtime = {
      profileId: data.get("runtimeProfileId"),
      extensionSelection
    };
    delete input.runtimeProfileId;
    delete input.provider;
    delete input.executable;
    try {
      await api(existing ? `/api/agents/${existing.id}` : "/api/agents", { method: existing ? "PUT" : "POST", body: JSON.stringify(input) });
      closeModal();
      toast(existing ? $t("数字员工「{0}」已更新并绑定 {1} Runtime。", [input.name, runtimeLabel(provider)]) : $t("数字员工「{0}」已创建并绑定 {1} Runtime。", [input.name, runtimeLabel(provider)]));
      await refresh();
    } catch (error) { toast(error.message, true); }
  });
}

const newAgentModal = () => agentModal();

function configurationDeletionModal(kind, id) {
  const item = (kind === "agent" ? state.agents : kind === "role" ? state.roles : state.teams).find(item => item.id === id);
  if (!item) return toast($t("配置不存在，请刷新列表。"), true);
  const title = kind === "agent" ? $t("删除数字员工") : kind === "role" ? $t("删除角色") : $t("删除团队");
  const hint = kind === "role"
    ? $t("仍有员工绑定（含停用员工）时会拒绝删除并列出绑定员工，请先在员工中解除绑定；已冻结任务中的角色提示词快照保留，历史仍可核验。")
    : kind === "agent" ? $t("从当前员工、团队与群聊中移除；在途任务继续执行，历史对话保留。") : $t("仅删除团队标识，任务与已创建群聊的成员及历史保留。");
  openModal(`<h2>${title}</h2><p class="modal-intro">${$t("确认删除「{0}」？此操作不可恢复。", [esc(item.name)])}</p><p class="field-hint">${hint}</p><p data-delete-error role="alert"></p><div class="form-actions"><button class="ghost-button" data-close-modal>${$t("取消")}</button><button class="small-button danger" data-confirm-configuration-delete>${title}</button></div>`);
  const button = $("[data-confirm-configuration-delete]"), message = $("[data-delete-error]");
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { await api(`/api/${kind === "agent" ? "agents" : kind === "role" ? "roles" : "teams"}/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" }); if (button.isConnected) closeModal(); toast(kind === "agent" ? $t("数字员工已删除。") : kind === "role" ? $t("角色已删除。") : $t("团队已删除。")); await refresh(); }
    catch (error) { if (button.isConnected) { message.textContent = error.message; button.disabled = false; } else toast(error.message, true); }
  });
}

function employeeSearchResults(agents, query, selectedIds, limit = 20) {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return [];
  return agents.filter(agent => agent.status === "active" && !selectedIds.has(agent.id) &&
    [agent.name, agent.description, ...(agent.capabilities || [])].join(" ").toLocaleLowerCase().includes(term)).slice(0, limit);
}

function mountEmployeePicker(host, { agents, selectedIds, name, inputId, multiple }) {
  const selected = new Set(selectedIds);
  host.classList.add("employee-picker");
  host.innerHTML = `<div class="employee-search"><input id="${inputId}" type="search" autocomplete="off" placeholder="${$t("搜索员工姓名或能力…")}" aria-controls="${inputId}-results" /><div class="employee-search-results" id="${inputId}-results" hidden></div><small class="field-hint" data-search-status role="status">${$t("输入关键词搜索，每次最多显示 20 位。")}</small></div><div class="selected-employees" data-selected-employees></div>`;
  const input = host.querySelector("input"), results = host.querySelector(".employee-search-results"), picked = host.querySelector("[data-selected-employees]");
  const renderSelected = () => {
    const items = agents.filter(agent => selected.has(agent.id));
    picked.innerHTML = `<div class="employee-selection-count">${multiple ? $t("已选 {0} 位员工", [items.length]) : $t("当前项目经理")}</div>` + (items.length ? items.map(agent => `<div class="selected-employee"><input type="hidden" name="${name}" value="${esc(agent.id)}" /><span class="check-avatar ${roleColor(agent)}">${esc(initialsOf(agent))}</span><div class="employee-picker-copy"><strong>${esc(agent.name)}${agent.status === "active" ? "" : $t("（已停用）")}</strong><small>${esc(agent.description || $t("未填写简介"))}</small></div><button type="button" class="text-action" data-remove-employee="${esc(agent.id)}" aria-label="${$t("移除{0}", [esc(agent.name)])}">${$t("移除")}</button></div>`).join("") : `<p class="field-hint">${$t("尚未选择员工，请在上方搜索添加。")}</p>`);
  };
  const search = () => {
    const matches = employeeSearchResults(agents, input.value, selected);
    results.hidden = !input.value.trim();
    results.innerHTML = matches.length ? matches.map(agent => `<button type="button" data-pick-employee="${esc(agent.id)}"><span class="check-avatar ${roleColor(agent)}">${esc(initialsOf(agent))}</span><span class="employee-picker-copy"><strong>${esc(agent.name)}</strong><small>${esc(agent.description || $t("未填写简介"))}</small></span><span>${multiple ? $t("添加") : $t("选择")}</span></button>`).join("") : `<p class="field-hint">${$t("未找到可添加的员工，试试其他关键词。")}</p>`;
    host.querySelector("[data-search-status]").textContent = input.value.trim() ? $t("显示 {0} 位候选员工，最多 20 位；可继续输入缩小范围。", [matches.length]) : $t("输入关键词搜索，每次最多显示 20 位。");
  };
  input.addEventListener("input", search);
  input.addEventListener("keydown", event => {
    if (event.key === "ArrowDown") { event.preventDefault(); results.querySelector("button")?.focus(); }
    if (event.key === "Enter") event.preventDefault();
    if (event.key === "Escape") { event.stopPropagation(); input.value = ""; search(); }
  });
  results.addEventListener("keydown", event => {
    const buttons = [...results.querySelectorAll("button")], index = buttons.indexOf(document.activeElement);
    if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
    if (event.key === "Escape") { event.stopPropagation(); input.focus(); input.value = ""; search(); }
  });
  host.addEventListener("click", event => {
    const add = event.target.closest("[data-pick-employee]"), remove = event.target.closest("[data-remove-employee]");
    if (add) { if (!multiple) selected.clear(); selected.add(add.dataset.pickEmployee); input.value = ""; }
    else if (remove) selected.delete(remove.dataset.removeEmployee);
    else return;
    renderSelected(); search(); input.focus(); clearInvalidField(input);
  });
  renderSelected();
}

async function editTaskMembers() {
  await loadCatalogReferences();
  const workspace=state.workspace,run=workspace.run;
  const members=workspaceAgents(workspace,state.agents);
  const locked=new Set([run.manager.id,...workspace.traces.filter(t=>t.status==='running').map(t=>t.agentId),...(workspace.dispatches || []).filter(d=>!['done','cancelled'].includes(d.status)).map(d=>d.recipientAgentId)]);
  openModal(`<h2>${$t("任务成员")}</h2><form id="task-members-form"><div id="run-member-picker"></div><p class="field-hint">${$t("保留当前经理；正在执行、等待处理或回复的成员暂不能移除。")}</p><p role="alert" data-member-error></p><div class="form-actions"><button class="ghost-button" type="button" data-close-modal>${$t("取消")}</button><button class="primary-button" type="submit">${$t("保存")}</button></div></form>`);
  const catalog=[...members,...state.agents.filter(a=>a.status==='active'&&a.id!==run.manager.sourceAgentId&&!members.some(m=>m.id===a.id))];
  const selection=createEmployeeMultiSelect($('#run-member-picker'),{id:'run-members',label:$t("数字员工"),placeholder:$t("添加员工"),esc,items:catalog,selectedIds:members.map(a=>a.id),lockedIds:[...locked],lockReason:id=>id===run.manager.id?$t("必须保留当前项目经理"):$t("此员工有尚未结束的执行或交接"),detail:agent=>`<small>${esc(agent.description || '')}</small>`});
  $('#task-members-form').onsubmit=async event=>{
    event.preventDefault();const button=event.currentTarget.querySelector('[type=submit]');button.disabled=true;
    try{await api(`/api/runs/${run.id}/members`,{method:'PUT',body:JSON.stringify({memberAgentIds:selection.value()})});closeModal();await loadWorkspace(run.id);toast($t("任务成员已更新。"));}
    catch(error){$('[data-member-error]').textContent=error.message;button.disabled=false;}
  };
}

async function teamModal(existing = null) {
  await loadCatalogReferences();
  openModal(`
    <h2>${existing ? $t("编辑团队") : $t("创建团队")}</h2>
    <form id="team-form" novalidate>
      <div class="form-field"><label for="team-name">${$t("团队名称")} <b>*</b></label><input id="team-name" name="name" value="${esc(existing?.name || "")}" placeholder="${$t("例如：产品交付组")}" /><div class="field-error"></div></div>
      <div class="form-field"><label for="team-mission">${$t("团队使命")}</label><textarea id="team-mission" name="mission" rows="2">${esc(existing?.mission || "")}</textarea></div>
      <div class="form-field"><div id="team-members-picker"></div><div class="field-error"></div></div>
      <label class="directory-enabled-control team-enabled-control"><input type="checkbox" data-enabled-toggle ${!existing || existing.status==='active'?'checked':''}><span><strong>${$t("启用此团队")}</strong><small>${$t("停用后不在新任务的团队列表中显示")}</small></span></label><input type="hidden" name="status" value="${existing?.status==='inactive'?'inactive':'active'}">
      <div class="form-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button><button type="submit" class="primary-button">${existing ? $t("保存修改") : $t("创建团队")}</button></div>
    </form>`);
  const form = $("#team-form"); form.closest('.modal').classList.add('team-config-modal');
  form.querySelector('[data-enabled-toggle]').onchange=event=>{form.elements.status.value=event.target.checked?'active':'inactive';};
  const selection = createEmployeeMultiSelect($('#team-members-picker'), { id:'team-members', label:$t("团队员工"), placeholder:$t("搜索并添加员工"), esc, items:state.agents, selectedIds:existing?.memberAgentIds || [], detail: agent => `<small>${esc(agent.description || $t("数字员工@@item"))}</small>` });
  form.addEventListener('submit', async event => {
    event.preventDefault(); clearInvalid(form);
    if (!form.name.value.trim()) { setInvalid(form.name, $t("请填写团队名称。")); return; }
    try {
      await api(existing ? `/api/teams/${existing.id}` : '/api/teams', { method:existing ? 'PUT' : 'POST', body:JSON.stringify({name:form.name.value,mission:form.mission.value,memberAgentIds:selection.value(),status:form.elements.status.value}) });
      closeModal(); toast($t("团队已保存。")); await refresh();
    } catch(error) { toast(error.message,true); }
  });
}

const newTeamModal = () => teamModal();

const automationUI = createAutomationUI({ api, esc, pill, exactTime, toast, catalog: () => state, showWorkflow: workflowDetails, headerActions:$('#automations-header-actions'),
  edit: (existing, { draft } = {}) => newTaskModal({ automation: true, existing, draft }),
  navigate: id => { state.automationId=id; setView("automations"); },
  openRun: runId => { state.selectedRunId=runId; state.workspace=null; setView("workspace"); void loadWorkspace(runId); },
  confirmDelete: (item, remove) => { openModal(`<h2>${$t("删除自动化")}</h2><p>${$t("永久删除「{0}」及全部触发记录和对应任务？正在执行的任务会先终止，此操作无法撤销。", [esc(item.title)])}</p><div class="form-actions"><button class="ghost-button" data-close-modal>${$t("取消")}</button><button class="danger-button" id="confirm-auto-delete">${$t("删除")}</button></div>`); $('#confirm-auto-delete').onclick=async event=>{event.currentTarget.disabled=true;try{await remove();closeModal();}catch(error){toast(error.message,true);if($('#confirm-auto-delete'))$('#confirm-auto-delete').disabled=false;}}; }
});

// Pages call back into navigation and the active workspace after all controllers are assembled.
const { latestExecutedAgentId, showEmployeeDetail, workspaceDetailsMarkup, updateWorkspaceMarkup } = createWorkspaceDetails({ communicationUI });
const { runTask, editTaskDraft, sendInstruction, openCompletionModal, retryScheduledWorkspace, retryFailedWorkspace, retryFailedOrchestration, openDeleteTaskModal, openTerminateModal, pauseWorkspaceRun, resumeWorkspaceRun } = createTaskActions({ refresh, setView, advanceInbox, refreshInbox, renderInbox, confirmTaskOutgoing: (...args) => confirmTaskOutgoing(...args), renderCollaboration: (...args) => renderCollaboration(...args), loadCollaboration: (...args) => loadCollaboration(...args), loadWorkspace: (...args) => loadWorkspace(...args), newTaskModal });
const { confirmTaskOutgoing, detailsTab, handleLaneAction, renderCollaboration, loadCollaboration } = createCollaboration({ lanes, renderWorkspace: (...args) => renderWorkspace(...args), openCollaborationTurn: (...args) => openCollaborationTurn(...args), sendInstruction, openCompletionModal, retryFailedWorkspace, retryFailedOrchestration });
const { renderWorkspace, renderConsolePage, openCollaborationTurn, loadConsolePage, loadWorkspace } = createWorkspace({ lanes, latestExecutedAgentId, workspaceDetailsMarkup, updateWorkspaceMarkup, detailsTab, renderCollaboration, loadCollaboration, connectEvents: (...args) => connectEvents(...args), render });
const { refreshWorkspaceTopics, connectEvents } = createLiveEvents({ refreshDirectory, communicationUI, refreshNavigation, renderTasks, renderConsolePage, loadConsolePage, loadWorkspace, automationUI });
onMarkdownReady(renderWorkspace);

/* ---------- 全局交互 ---------- */
document.addEventListener("toggle", event => {
  const folder=event.target;
  if(folder.isConnected && folder.hasAttribute?.('data-directory-path')){
    const path=folder.dataset.directoryPath,view=workspaceView();view.directoryOpen[path]=folder.open;
    if(folder.open && !view.directoryPages?.[path])void loadWorkingDirectory(state.selectedRunId,{path});
  }
  const stream = event.target.closest?.('#trace-stream, [data-communication-stream]');
  if (stream) observeConsoleContent(stream);
}, true);

function render() {
  renderShell();
  const views = { inbox: renderInbox, overview: renderOverview, tasks: renderTasks, teams: renderTeams, workflows: renderWorkflows, agents: renderAgents, roles: renderRoles, manual: renderManual, workspace: renderWorkspace };
  if (state.currentView === "automations") automationUI.mount($("#automations-root"),state.automationId);
  if (state.currentView === "communication") communicationUI.mount($("#communication-root"), state, state.selectedChatId);
  if (state.currentView === "settings") settingsUI.mount($("#settings-root"), state.settingsPage);
  if (state.currentView === "mcp-marketplace") mcpMarketplaceUI.mount($("#mcp-marketplace-root"));
  if (state.currentView === "marketplace") marketplaceUI.mount($("#marketplace-root"));
  views[state.currentView]?.();
}

// Modules (marketplace, automations) publish counts on their view; keep the titlebar in step.
const titleCountObserver = new MutationObserver(renderTitleCount);
for (const view of document.querySelectorAll("main.main-content > .view")) titleCountObserver.observe(view, { attributes: true, attributeFilter: ["data-title-count", "class"] });
$("#agents-role-filter").addEventListener("change", () => { state.listPages.agents = 1; queryDirectorySoon(); });
$("#agents-search").addEventListener("input", () => {
  state.listPages.agents = 1;
  queryDirectorySoon();
});
for (const [key, render] of [["teams", renderTeams], ["workflows", renderWorkflows], ["roles", renderRoles]]) $("#" + key + "-search").addEventListener("input", () => {
  state.listPages[key] = 1;
  queryDirectorySoon();
});
function queryTaskDirectory() {
  const fields = new FormData($('#task-search-form'));
  state.taskSearch = { name:String(fields.get('name') || ''), status:String(fields.get('status') || 'all'), workflow:String(fields.get('workflow') || 'all') };
  state.listPages[state.taskArchiveView ? 'archive' : 'tasks'] = 1;
  queryDirectorySoon();
}
document.addEventListener('input', event => {
  if (event.target.matches('#task-search-form input[name=name]')) queryTaskDirectory();
});
document.addEventListener('change', event => {
  if (event.target.matches('#task-search-form select')) { state.taskChip = 'all'; queryTaskDirectory(); }
});
document.addEventListener('submit', event => {
  if (event.target.id === 'task-search-form') { event.preventDefault(); queryTaskDirectory(); }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && event.target.closest('.task-filter-control')) {
    event.preventDefault(); event.stopPropagation();
    closeFloatingLists(event.target.closest('.task-filter-control'));
    $('[data-task-filters]').focus();
  }
});

// Drawers are non-modal, so their outside clicks target the directory, not the
// dialog backdrop. Keep nested top-layer popovers inside the drawer's DOM scope.
document.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !$("#modal-backdrop").open) return;
  const drawer = $("#modal-backdrop .detail-drawer");
  if (drawer && !drawer.contains(event.target)) closeModal();
}, {capture:true});
document.addEventListener("click", (event) => {
  const el = (selector) => event.target.closest(selector);
  let target;
  const taskCard = event.target.closest('#tasks-table .task-row, #tasks-table .board-task');
  if (taskCard && !event.target.closest('button,a,input,summary,details')) { taskCard.querySelector('.task-title-link,h4 button')?.click(); return; }
  if ((target = el('[data-task-filters]'))) {
    const list = $('#task-filter-panel');
    const popup = createFloatingList(target,list,{minWidth:240,onClose:()=>target.setAttribute('aria-expanded','false')});
    if (target.getAttribute('aria-expanded') === 'true') popup.close();
    else { target.setAttribute('aria-expanded','true'); popup.open(); list.querySelector('select').focus(); }
    return;
  }
  if ((target = el('[data-task-chip]'))) {
    state.taskChip = target.dataset.taskChip; state.taskSearch.status = 'all';
    $('#task-search-form select[name=status]').value = 'all'; state.listPages.tasks = 1;
    return setView('tasks', {taskArchiveView:false});
  }
  if ((target = el('[data-task-layout]'))) { state.taskLayout=target.dataset.taskLayout; renderTasks(); return; }
  if ((target = el('[data-command-palette]'))) return openCommandPalette();
  if ((target = el('[data-sidebar-new-task]'))) return newTaskModal();
  if ((target = el('[data-toggle-sidebar]'))) return toggleSidebar();
  if ((target = el('[data-inbox-view]'))) { state.inboxReceipt = null; state.inboxView = target.dataset.inboxView; state.inboxSelection = null; void refreshInbox().then(renderInbox); return; }
  if ((target = el('[data-inbox-page]'))) { state.inboxPages ||= {}; state.inboxPages[target.dataset.inboxStatus] = Number(target.dataset.inboxPage); void refreshInbox().then(renderInbox); return; }
  if ((target = el('[data-inbox-select]'))) { state.inboxReceipt = null; state.inboxSelection = target.dataset.inboxSelect; renderInbox(); return; }
  if ((target = el('[data-inbox-retry]'))) { void refreshInbox().then(renderInbox); return; }
  if ((target = el('[data-inbox-confirm]'))) { const runId=target.dataset.inboxConfirm; target.disabled=true; void api(`/api/runs/${encodeURIComponent(runId)}/workspace?view=compact`).then(workspace=>{if(target.isConnected && state.currentView==='inbox' && !$('#modal-backdrop').open)openCompletionModal(runId,workspace);}).catch(error=>toast(error.message,true)).finally(()=>{if(target.isConnected)target.disabled=false;}); return; }
  if ((target = el('[data-inbox-artifact]'))) {
    const { runId, inboxArtifact } = target.dataset;
    const base = `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(inboxArtifact)}`;
    target.disabled = true;
    void api(base + '/content').then(file => {
      if (!target.isConnected || state.currentView !== 'inbox' || $('#modal-backdrop').open) return;
      const content = file.audio || file.video ? '<div data-inbox-media></div>'
        : `<pre class="inbox-artifact-content">${esc(file.content || $t("该文件没有可显示的文本内容。"))}</pre>`;
      openModal(`<h2>${esc(file.artifact.name)}</h2><p class="modal-intro">${$t("已保存的交付快照")}</p>${content}`);
      if (file.audio || file.video) showSnapshotMedia($('[data-inbox-media]'), file, base);
    }).catch(error => toast(error.message, true)).finally(() => { if (target.isConnected) target.disabled = false; });
    return;
  }
  if ((target = el('[data-agent-detail]'))) { const agent = state.agents.find(item => item.id === target.dataset.agentDetail); if(agent)void showEmployeeDetail(agent,{drawer:true}); return; }
  if ((target = el('[data-employee-layout]'))) { state.employeeLayout=target.dataset.employeeLayout;renderAgents();return; }
  if ((target = el('[data-agent-status]'))) { const button=target;button.disabled=true;void api(`/api/agents/${encodeURIComponent(button.dataset.agentStatus)}`,{method:'PUT',body:JSON.stringify({status:button.dataset.status})}).then(async()=>{toast(button.dataset.status==='active'?$t("员工已启用。"):$t("员工已停用。"));await refresh();}).catch(error=>toast(error.message,true)).finally(()=>{if(button.isConnected)button.disabled=false;});return; }
  if ((target = el('[data-retry-directory]'))) return refresh({quiet:false});
  if ((target = el("[data-pagination] [data-page]"))) { const key = target.closest("[data-pagination]").dataset.pagination; state.listPages[key] = Number(target.dataset.page); if(directoryResources[key]||key==="archive")refreshDirectory({paint:true}).catch(error=>toast(error.message,true)); return; }
  if ((target = el("[data-chat-agent]"))) return communicationUI.open("agent", target.dataset.chatAgent);
  if ((target = el("[data-chat-team]"))) return communicationUI.open("team", target.dataset.chatTeam);
  if ((target = el('[data-new-team-task]'))) return newTaskModal({teamId:target.dataset.newTeamTask});
  if ((target = el("#logout-button"))) {
    const button = target;
    return confirmDialog({ title: $t("退出登录"), message: $t("确定退出当前账号？"), confirmLabel: $t("退出登录"), danger: true }).then(async confirmed => {
      if (!confirmed) return;
      button.disabled = true; button.textContent = $t("退出中…");
      try { await api("/api/auth/logout", { method: "POST", body: "{}" }); location.replace("/login"); }
      catch (error) { toast(error.message, true); button.disabled = false; button.textContent = $t("退出登录"); }
    });
  }
  if ((target = el("[data-send-instruction]"))) {
    event.preventDefault();
    return sendInstruction({ preventDefault() {}, currentTarget: target.closest("form") });
  }
  if ((target = el(".nav-item[data-view]"))) { if(target.dataset.view === "automations")state.automationId=null; return setView(target.dataset.view, { taskArchiveView: target.dataset.view === "tasks" ? false : state.taskArchiveView }); }
  if ((target = el("[data-goto]"))) return setView(target.dataset.goto, { taskArchiveView: target.dataset.goto === "tasks" ? false : state.taskArchiveView });
  if ((target = el("[data-open-runtime-settings]"))) { state.settingsPage = "runtime"; return setView("settings"); }
  if ((target = el("[data-manual-page]"))) {
    state.manualPage = target.dataset.manualPage;
    return setView("manual");
  }
  if ((target = el("[data-manual-next]"))) {
    event.preventDefault();
    state.manualPage = state.manualPage === "data-model" ? "system-architecture" : state.manualPage === "system-architecture" ? "task-flow" : "data-model";
    return setView("manual");
  }
  if((target=el('[data-workflow-view]'))) {
    const {scope,key,workflowView:action}=target.dataset;
    if(action==='format'){const button=target;button.disabled=true;void formatWorkflowGraph(scope,key).catch(error=>toast(error.message,true)).finally(()=>{if(button.isConnected)button.disabled=false;});return;}
    if(action==='fit')return fitWorkflowGraph(scope,key);
    if(action==='reset')return resetWorkflowGraph(scope,key);
    return zoomWorkflowGraph(scope,key,action==='zoom-in'?.16:-.16);
  }
  if ((target = el("[data-diagram-action]"))) {
    const key = target.dataset.diagramKey;
    const update = (scale) => { const label = $(`[data-diagram-scale="${key}"]`); if (label) label.textContent = `${Math.round(scale * 100)}%`; };
    if (target.dataset.diagramAction === "fit") return fitManualGraph(key, update);
    return zoomManualGraph(key, target.dataset.diagramAction === "zoom-in" ? .16 : -.16, update);
  }
  if ((target = el('[data-action="new-task"]'))) return newTaskModal();
  if ((target = el('[data-action="new-team"]'))) return newTeamModal();
  if ((target = el('[data-action="new-workflow"]'))) return workflowModal();
  if ((target = el('[data-action="new-agent"]'))) return newAgentModal();
  if ((target = el('[data-action="new-role"]'))) return newRoleModal();
  if ((target = el("[data-edit-role]"))) {
    const role = state.directoryPages?.roles?.items.find((item) => item.id === target.dataset.editRole);
    return role ? roleModal(role) : toast($t("角色不存在，请刷新列表。"), true);
  }
  if ((target = el('[data-clone-role]'))) { const role=state.directoryPages?.roles?.items.find(item=>item.id===target.dataset.cloneRole);return role?roleModal(null,{draft:{...role,name:$t("{0} 副本", [role.name])}}):toast($t("角色不存在，请刷新列表。"),true); }
  if ((target = el("[data-delete-role]"))) return configurationDeletionModal("role", target.dataset.deleteRole);
  if ((target = el("[data-edit-agent]"))) {
    const agent = state.directoryPages?.agents?.items.find((item) => item.id === target.dataset.editAgent);
    return agent ? agentModal(agent) : toast($t("数字员工不存在。"), true);
  }
  if ((target = el('[data-clone-agent]'))) { const agent=state.directoryPages?.agents?.items.find(item=>item.id===target.dataset.cloneAgent);return agent?agentModal(null,{draft:{...agent,name:$t("{0} 副本", [agent.name])}}):toast($t("数字员工不存在，请刷新列表。"),true); }
  if ((target = el("[data-edit-team]"))) {
    const team = state.directoryPages?.teams?.items.find((item) => item.id === target.dataset.editTeam);
    return team ? teamModal(team) : toast($t("团队不存在。"), true);
  }
  if ((target = el("[data-delete-agent]"))) return configurationDeletionModal("agent", target.dataset.deleteAgent);
  if ((target = el("[data-delete-team]"))) return configurationDeletionModal("team", target.dataset.deleteTeam);
  if ((target = el("[data-edit-workflow]"))) {
    closeModal();
    const workflow = state.directoryPages?.workflows?.items.find((item) => item.id === target.dataset.editWorkflow);
    return workflow ? workflowModal(workflow) : toast($t("工作流不存在。"), true);
  }
  if ((target = el("[data-workflow-details]"))) {
    const workflow = state.directoryPages?.workflows?.items.find((item) => item.id === target.dataset.workflowDetails);
    return workflow ? workflowDetails(workflow) : toast($t("工作流不存在。"), true);
  }
  if ((target = el("[data-delete-workflow]"))) {
    const workflow = state.directoryPages?.workflows?.items.find((item) => item.id === target.dataset.deleteWorkflow);
    if (!workflow) return;
    return confirmDialog({ title: $t("删除工作流"), message: $t("删除工作流「{0}」？该操作不可恢复。", [workflow.name]), confirmLabel: $t("删除工作流"), danger: true })
      .then((accepted) => accepted ? api(`/api/workflow-templates/${workflow.id}`, { method: "DELETE" }).then(async () => { toast($t("工作流已删除。")); await refresh(); }).catch((error) => toast(error.message, true)) : undefined);
  }
  if ((target = el("[data-close-modal]")) || event.target.id === "modal-close") return closeModal();
  if (event.target.id === "modal-backdrop" && modalAllowsLightDismiss()) return closeModal();
  if (event.target.id === "notify-button") return toast($t("通知中心即将支持。"));
  if ((target = el("#live-indicator"))) return toast(state.eventSource ? $t("当前任务已连接实时同步。") : $t("尚未连接任务实时同步。"));
  if ((target = el("[data-open-run]"))) {
    state.selectedAgentId = null;
    state.selectedRunId = target.dataset.openRun;
    setView("workspace");
    return loadWorkspace(target.dataset.openRun);
  }
  if ((target = el("[data-open-task]"))) {
    const run = runOfTask(target.dataset.openTask);
    state.selectedAgentId = null;
    state.selectedRunId = run?.id || null;
    setView("workspace");
    return run ? loadWorkspace(run.id) : renderWorkspace();
  }
  if ((target = el("[data-run-task]"))) return runTask(target.dataset.runTask);
  if ((target = el('[data-edit-task]'))) return editTaskDraft(target.dataset.editTask);
  if ((target = el("[data-task-center-page]"))) return setView("tasks", { taskArchiveView: target.dataset.taskCenterPage === "archive" });
  if ((target = el("[data-task-pin]"))) {
    const action = target.dataset.pinned === 'true' ? 'unpin' : 'pin';
    return api(`/api/tasks/${encodeURIComponent(target.dataset.taskPin)}/${action}`,{method:'POST',body:'{}'}).then(() => refresh()).catch(error => toast(error.message,true));
  }
  if ((target = el("[data-archive-task]"))) {
    const task = state.tasks.find((item) => item.id === target.dataset.archiveTask);
    if (!task) return;
    return confirmDialog({ title: $t("归档任务"), message: $t("归档已完成任务「{0}」？它会从默认列表移入归档历史，全部交付记录仍可查看。", [task.title]), confirmLabel: $t("归档任务") })
      .then((accepted) => accepted ? api(`/api/tasks/${task.id}/archive`, { method: "POST", body: "{}" }).then(async () => { toast($t("任务已归档，交付记录已保留。")); await refresh(); }).catch((error) => toast(error.message, true)) : undefined);
  }
  if ((target = el("[data-unarchive-task]"))) return api(`/api/tasks/${target.dataset.unarchiveTask}/unarchive`, { method: "POST", body: "{}" }).then(async () => { toast($t("任务已恢复到任务中心。")); await refresh(); }).catch((error) => toast(error.message, true));
  if ((target = el("[data-delete-task]"))) return openDeleteTaskModal(target.dataset.deleteTask);
  if ((target = el("[data-task-mention]"))) { const input = $("#instruction-text"); input.focus(); input.setRangeText("@", input.selectionStart, input.selectionEnd, "end"); input.dispatchEvent(new Event("input", {bubbles:true})); return; }
  if ((target = el("[data-close-task-details]"))) { workspaceView().detailsByTab ||= {}; workspaceView().detailsByTab[detailsTab(workspaceView())] = false; renderWorkspace(); $("[data-toggle-task-details]")?.focus(); return; }
  if ((target = el("[data-toggle-task-details]"))) { workspaceView().detailsByTab ||= {}; workspaceView().detailsByTab[detailsTab(workspaceView())] = !workspaceView().detailsOpen; return renderWorkspace(); }
  if ((target = el("[data-toggle-task-description]"))) { workspaceView().descriptionExpanded = !workspaceView().descriptionExpanded; return renderWorkspace(); }
  if ((target = el("[data-edit-task-members]"))) return editTaskMembers();
  if ((target = el("[data-task-member-console]"))) { state.selectedAgentId=target.dataset.taskMemberConsole;workspaceView().tab='console';workspaceView().jumpLatest=true;return renderWorkspace(); }
  if ((target = el("[data-task-member-detail]"))) { const member=workspaceAgents(state.workspace,state.agents).find(a=>a.id===target.dataset.taskMemberDetail);if(member)void showEmployeeDetail({...member,taskRole:member.id===state.workspace.run.manager.id ? "manager" : "member"});return; }
  if ((target = el("[data-task-workflow-details]"))) return workflowDetails(workflowDisplay(state.workspace.run.task.workflowSnapshot), { frozen: true });
  if ((target = el("[data-collab-view]"))) {
    const view=workspaceView();view.collabView=target.dataset.collabView;
    renderWorkspace();
    if (view.collabView==='records') void loadCollaboration();
    document.querySelector(`[data-collab-view="${view.collabView}"]`)?.focus({preventScroll:true});
    return;
  }
  if ((target = el("[data-ws-tab]"))) { workspaceView().jumpLatest = true; workspaceView().tab = target.dataset.wsTab; renderWorkspace(); if(target.dataset.wsTab==='collaboration' && workspaceView().collabView!=='lanes')return loadCollaboration().catch(error=>toast(error.message,true)); if (target.dataset.wsTab === "diff" && workspaceView().changes && !workspaceView().changesLoading) return loadWorkingChanges(state.selectedRunId); if (workspaceView().tab === "directory" && workspaceView().directory && !workspaceView().directoryLoading) return loadWorkingDirectory(state.selectedRunId); return; }
  if ((target = el("[data-reload-workspace]"))) return loadWorkspace();
  if ((target = el('[data-retry-collaboration]'))) return loadCollaboration(undefined,{older:Boolean(workspaceView().collaborationRetryOlder)});
  if ((target = el("[data-load-directory]"))) return loadWorkingDirectory(state.selectedRunId,{path:target.dataset.loadDirectory});
  if ((target = el("[data-load-more-directory]"))) return loadWorkingDirectory(state.selectedRunId,{path:target.dataset.loadMoreDirectory,more:true});
  if ((target = el("[data-console-reset]"))) return loadConsolePage(state.selectedRunId, state.selectedAgentId, { reset: true, traceId: null });
  if ((target = el("[data-console-retry]"))) return loadConsolePage(state.selectedRunId, state.selectedAgentId, consolePage(state.selectedRunId, state.selectedAgentId).retryOptions || {});
  if ((target = el("[data-back-to-tasks]"))) { if(state.workspace?.run.task.kind === "automation") { state.automationId=state.workspace.run.task.automationId; return setView("automations"); } return setView("tasks"); }
  if ((target = el("[data-open-acceptance-directory]"))) { workspaceView().tab = "directory"; return renderWorkspace(); }
  if ((target = el("[data-select-working-file]"))) return loadWorkingFile(state.selectedRunId, target.dataset.selectWorkingFile);
  if ((target = el("[data-download-working-file]"))) return downloadWorkingFile(state.selectedRunId);
  if ((target = el("[data-select-diff]"))) return loadWorkingDiff(state.selectedRunId, target.dataset.selectDiff);
  if ((target = el("[data-diff-layout]"))) { workspaceView().diffLayout = target.dataset.diffLayout; return renderWorkingChanges(state.selectedRunId); }
  if ((target = el("[data-diff-scope]"))) { const view = workspaceView(); view.diffFull = target.dataset.diffScope === 'full'; return view.selectedDiffPath ? loadWorkingDiff(state.selectedRunId, view.selectedDiffPath) : renderWorkingChanges(state.selectedRunId); }
  if ((target = el("[data-refresh-changes]"))) return loadWorkingChanges(state.selectedRunId);
  if ((target = el("[data-refresh-directory]"))) return loadWorkingDirectory(state.selectedRunId);
  if ((target = el("[data-expand-collaboration-body]"))) {
    const body = target.closest("[data-collaboration-body]"), expanded = !body.classList.contains("is-expanded");
    body.classList.toggle("is-expanded", expanded);
    target.setAttribute("aria-expanded", String(expanded)); target.textContent = expanded ? $t("收起") : $t("展开全文");
    workspaceView().disclosures["body:" + body.dataset.collaborationBody] = expanded;
    return;
  }
  if ((target = el("[data-collaboration-latest]"))) { workspaceView().jumpLatest=true;return loadCollaboration(undefined,{latest:true}).catch(error=>toast(error.message,true)); }
  if ((target = el('[data-clear-reply]'))) { workspaceView().replyToMessageId='';workspaceView().sendRequest=null; renderWorkspace(); $('#instruction-text')?.focus({preventScroll:true}); return; }
  if ((target = el("[data-answer-message]"))) { workspaceView().replyToMessageId = target.dataset.answerMessage;workspaceView().sendRequest=null; renderWorkspace(); $("#instruction-text").focus({ preventScroll: true }); return; }
  if ((target = el("[data-open-collaboration-trace]"))) { void openCollaborationTurn(target.dataset.openCollaborationTrace, target.dataset.startMessageId); return; }
  if ((target = el("[data-open-acceptance-review]"))) { const trace = state.workspace?.traces.find((item) => item.id === target.dataset.openAcceptanceReview); if (!trace) return toast($t("经理交接记录在当前 Run 中不可读取。"), true); state.selectedAgentId = trace.agentId; workspaceView().jumpLatest = true; workspaceView().tab = "console"; loadConsolePage(state.selectedRunId, trace.agentId, { reset: true, traceId: trace.id }); renderWorkspace(); return; }
  if ((target = el("[data-console-latest]"))) return loadConsolePage(state.selectedRunId, state.selectedAgentId, { reset: true, traceId: null });
  if ((target = el("[data-select-agent]"))) { state.selectedAgentId = target.dataset.selectAgent; workspaceView().jumpLatest = true; return renderWorkspace(); }
  if ((target = el("[data-mention-insert]"))) {
    const textarea = $("#instruction-text");
    if (!textarea || textarea.disabled) return;
    const upto = textarea.value.slice(0, textarea.selectionStart);
    const prefix = upto.replace(/@[^\s@]{0,12}$/, `@${target.dataset.mentionInsert} `);
    textarea.value = prefix + textarea.value.slice(textarea.selectionStart);
    textarea.setSelectionRange(prefix.length, prefix.length);
    workspaceView().draft = textarea.value;
    workspaceView().draftRevision=(workspaceView().draftRevision || 0)+1;workspaceView().sendRequest=null;
    textarea.focus();
    $("#mention-list")?.classList.remove("show");
    closeFloatingList($("#mention-list"));
    return;
  }
  if ((target = el("[data-open-workspace-directory]"))) {
    const button = target;
    button.disabled = true;
    Promise.resolve().then(() => {
      if (!window.batonDesktop?.openWorkspaceDirectory) throw new Error($t("客户端打开目录接口不可用，请重新打开应用。"));
      return window.batonDesktop.openWorkspaceDirectory();
    }).catch(error => { toast(error.message || $t("打开工作目录失败，请重试。"), true); })
      .finally(() => { button.disabled = false; });
    return;
  }
  if ((target = el("[data-copy]"))) {
    const button = target;
    button.disabled = true;
    const copy = window.batonDesktop?.copyWorkspacePath
      ? () => window.batonDesktop.copyWorkspacePath(button.dataset.copy)
      : () => navigator.clipboard?.writeText ? navigator.clipboard.writeText(button.dataset.copy) : Promise.reject(new Error($t("当前环境不支持剪贴板")));
    Promise.resolve().then(copy).then(() => {
      button.textContent = $t("已复制");
      toast($t("已复制工作目录的绝对路径。"));
      setTimeout(() => { if (button.isConnected) button.textContent = $t("复制"); }, 2000);
    }).catch(() => { button.textContent = $t("重试"); toast($t("复制失败，请重试。"), true); })
      .finally(() => { button.disabled = false; });
    return;
  }
  if ((target = el("[data-open-completion-confirm]"))) return openCompletionModal(target.dataset.openCompletionConfirm);
  if ((target = el("[data-retry-scheduled]"))) return retryScheduledWorkspace(target.dataset.retryScheduled);
  if ((target = el("[data-retry-failed-node]"))) return retryFailedWorkspace(target.dataset.retryFailedNode, target.dataset.workflowNodeId);
  if ((target = el("[data-retry-orchestration]"))) return retryFailedOrchestration(target.dataset.retryOrchestration);
  if ((target = el("[data-pause-run]"))) return pauseWorkspaceRun(target.dataset.pauseRun);
  if ((target = el("[data-resume-run]"))) return resumeWorkspaceRun(target.dataset.resumeRun);
  if ((target = el("[data-terminate-run]"))) return openTerminateModal(target.dataset.terminateRun);
});

document.addEventListener("input", (event) => {
  if (event.target.id !== "instruction-text") return;
  workspaceView().draft = event.target.value;
  /* @ 提及：光标前文本以 @xxx 结尾时弹出角色建议 */
  const list = $("#mention-list");
  if (!list || !state.workspace) return;
  const upto = event.target.value.slice(0, event.target.selectionStart);
  const match = upto.match(/@([^\s@]{0,12})$/);
  if (!match) { list.classList.remove("show"); closeFloatingList(list); return; }
  const items = mentionables(workspaceAgents(state.workspace, state.agents)).filter((item) => item.name.includes(match[1]));
  list.innerHTML = items.length ? items.map((item, index) => `
    <button type="button" class="mention-item ${index === 0 ? "selected" : ""}" aria-selected="${index === 0}" data-mention-insert="${esc(item.name)}">
      <span class="check-avatar color-${esc(item.color || "system")}">${esc(item.name.slice(0, 1))}</span>
      ${esc(item.name)}<small>${esc(item.description || "")}</small>
    </button>`).join("") : `<div class="mention-empty">${$t("没有匹配的角色")}</div>`;
  list.classList.add("show");
  createFloatingList(event.target,list,{onClose:()=>list.classList.remove('show')}).open();
});

$("#modal-backdrop").addEventListener('cancel', event => {
  event.preventDefault();
  if (modalAllowsLightDismiss()) closeModal();
});
let navigationPrefixAt = 0;
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing && event.target.closest('#task-form')) { event.preventDefault(); const button=$('#task-form button[value=start]');if(button && !button.disabled)button.click();return; }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.isComposing) { event.preventDefault(); if (!$('#modal-backdrop').open) openCommandPalette(); return; }
  if ((event.metaKey || event.ctrlKey) && event.key === '\\' && !event.isComposing && !$('#modal-backdrop').open) { event.preventDefault(); toggleSidebar(); return; }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'i' && state.currentView === 'workspace' && !$('#modal-backdrop').open) { event.preventDefault(); $('[data-toggle-task-details]')?.click(); return; }
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing && !event.target.closest('input,textarea,select,[contenteditable=true]') && !$('#modal-backdrop').open) {
    if(event.key==='/'){const input=$('.view.active input[type=search]');if(input){event.preventDefault();input.focus();}return;}
    if (event.key.toLowerCase() === 'g') { navigationPrefixAt = Date.now(); return; }
    if (navigationPrefixAt && Date.now() - navigationPrefixAt < 1200) { navigationPrefixAt=0; const view = {i:'inbox',t:'tasks',e:'agents'}[event.key.toLowerCase()]; if(view){event.preventDefault();setView(view);return;} }
    if(event.key.toLowerCase()==='c'){event.preventDefault();newTaskModal(event.shiftKey?{automation:true}:{});return;}
    if(event.key.toLowerCase()==='m'){event.preventDefault();setView('communication');communicationUI.newConversation();return;}
    if(state.currentView==='workspace' && ['1','2','3'].includes(event.key)){event.preventDefault();$(['[data-ws-tab="collaboration"]','#directory-mode','#console-mode'][Number(event.key)-1])?.click();return;}
    if(['j','k'].includes(event.key)){const rows=$$('.view.active .task-title-link,.view.active [data-inbox-select],.view.active .employee-card h3 button');const index=rows.indexOf(document.activeElement);if(rows.length){event.preventDefault();rows[(index+(event.key==='j'?1:-1)+rows.length)%rows.length].focus();}return;}
  }
  if (event.target.id === "instruction-text" && !event.isComposing && event.keyCode !== 229) {
    const list = $("#mention-list");
    const items = list?.classList.contains("show") ? [...list.querySelectorAll("[data-mention-insert]")] : [];
    const modified = event.shiftKey || event.metaKey || event.altKey || event.ctrlKey;
    if (items.length && !modified && ["Enter", "Tab", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      let index = Math.max(0, items.findIndex((item) => item.classList.contains("selected")));
      if (["Enter", "Tab"].includes(event.key)) items[index].click();
      else { index = (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length; items.forEach((item, i) => { item.classList.toggle("selected", i === index); item.setAttribute("aria-selected", String(i === index)); }); items[index].scrollIntoView({ block: "nearest" }); }
      return;
    }
    if (event.key === "Enter") {
      if (modified) insertComposerLineBreak(event);
      else { event.preventDefault(); if (!state.workspace?.run.task.archivedAt) event.target.form.requestSubmit(); }
      return;
    }
  }
  if (event.key !== "Escape") return;
  if (state.currentView === "workspace" && workspaceView().detailsOpen && !$("#modal-backdrop").open && !$("#mention-list")?.classList.contains("show")) { $("[data-close-task-details]")?.click(); return; }
  if ($("#mention-list")?.classList.contains("show")) { $("#mention-list").classList.remove("show"); closeFloatingList($("#mention-list")); return; }
  $("#mention-list")?.classList.remove("show");
  if ($("#modal-backdrop").classList.contains("open") && modalAllowsLightDismiss()) closeModal();
});
window.matchMedia("(max-width: 1180px)").addEventListener("change", () => { if (state.currentView === "workspace" && state.workspace) renderWorkspace(); });
window.addEventListener("popstate", () => {
  const route = routeFromLocation();
  state.automationId = route.automationId || null;
  state.currentView = route.view;
  state.selectedChatId = route.chatId || null;
  state.selectedRunId = route.runId;
  state.manualPage = route.manualPage || "data-model";
  state.settingsPage = route.settingsPage || "general";
  state.taskArchiveView = Boolean(route.taskArchiveView);
  setView(route.view, { replace: true, taskArchiveView: state.taskArchiveView });
  if (route.view === "workspace" && route.runId) loadWorkspace(route.runId, { quiet: true });
});

/* ---------- 初始化：骨架屏 → bootstrap → 渲染 ---------- */
async function init() {
  // The static shell is translated once; dynamic views translate at render time.
  localizeStatic(document.body);
  if (location.pathname === "/settings") history.replaceState({}, "", "/settings/general");
  if (location.pathname === "/") history.replaceState({}, "", "/inbox");
  api("/api/auth/session").then(account => { $("#account-name").textContent = account.username; $(".user-card .user-avatar").textContent = initialsOf({ name: account.username }); }).catch(() => {});
  setInterval(() => { if (!session.resetRequestActive) api("/api/auth/session").catch(() => {}); }, 60000);
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
  const days = ["日", "一", "二", "三", "四", "五", "六"];
  const now = new Date();
  $("#hero-date").textContent = currentLocale() === "zh-CN"
    ? `${now.toLocaleDateString("zh-CN", { month: "long", day: "numeric" })} · 星期${days[now.getDay()]}`
    : now.toLocaleDateString(intlLocale(), { month: "long", day: "numeric", weekday: "long" });
  $("#stats-grid").innerHTML = Array.from({ length: 4 }, () =>
    '<div class="stat-card"><div class="skeleton" style="width:60px;height:10px">·</div><div class="skeleton" style="width:44px;height:26px;margin-top:10px">·</div><div class="skeleton" style="width:110px;height:9px;margin-top:9px">·</div></div>').join("");
  $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === (state.currentView === "workspace" ? "tasks" : state.currentView)));
  $$(".view").forEach((item) => item.classList.toggle("active", item.id === `${state.currentView}-view`));
  if(state.currentView==='tasks'){const key=state.taskArchiveView?'archive':'tasks';state.directoryStatus={[key]:{loading:true,error:null}};}
  render();
  const initialData = refresh();
  setInterval(refreshNavigation, 5000);
  // Reconcile a bounded tail after sleeps or missed SSE records without clearing the reader.
  const reconcileConsole = () => {
    if (document.visibilityState === 'hidden' || state.currentView !== 'workspace' || workspaceView().tab !== 'console' || !state.selectedAgentId) return;
    const page = consolePage(state.selectedRunId, state.selectedAgentId);
    if (page.loaded && !page.loading && !page.retryOptions?.older && !page.retryOptions?.reset) void loadConsolePage(state.selectedRunId, state.selectedAgentId);
  };
  setInterval(reconcileConsole, 5000);
  document.addEventListener('visibilitychange', () => { reconcileConsole(); refreshWorkspaceTopics(['tasks','chats','chat-console','automations']); });
  if (state.currentView === "workspace" && state.selectedRunId) await Promise.all([initialData, loadWorkspace(state.selectedRunId, { quiet: true })]);
  else if (state.currentView === "workspace") renderWorkspace();
}
init();
