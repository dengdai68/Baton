import { html, setHtml } from "./html.mjs";
// Assemble the desktop renderer and start the initial route.
import { $t, localizeStatic, currentLocale, intlLocale } from "../client/i18n.mjs";
import { openMessageFilePreview } from "./app/files.mjs";
import { createTaskLanes } from "./task-lanes.mjs";
import { createAutomationUI } from "./automations.mjs";
import { createCommunicationUI, formatCommunicationContent } from "./communication.js";
import { applyPreferences, normalizePreferences, PREFERENCES_KEY, readPreferences, savePreferences } from "./preferences.mjs";
import { createAppUpdateReminder, createSettingsUI } from "./settings.mjs";
import { createMarketplaceUI, createMcpMarketplaceUI } from "./marketplace.mjs";
import { formatExactTime as exactTime } from "/client/console-projections.mjs";
import { state, consolePage, workspaceView, session } from "./app/state.mjs";
import { loadVendor, $, toast, $$, pill, roleColor, initialsOf, actionMenu, bindActionMenus } from "./app/components.mjs";
import { laneRecovery } from "./app/recovery.mjs";
import { api } from "./app/api.mjs";
import { openModal, closeModal, confirmDialog, setInvalid, clearInvalid } from "./app/dialogs.mjs";
import { renderChatStream } from "./app/console-stream.mjs";
import { consoleContentCache, promptSnapshotCache, onMarkdownReady } from "./app/console-content.mjs";
import { createCatalog } from "./app/catalog.mjs";
import { createWorkspaceDetails } from "./app/workspace-details.mjs";
import { createCollaboration } from "./app/collaboration.mjs";
import { createWorkspace } from "./app/workspace.mjs";
import { createLiveEvents } from "./app/live-events.mjs";
import { createTaskActions } from "./app/task-actions.mjs";
import { createTaskForm } from "./app/task-form.mjs";
import { createPageData } from "./app/page-data.mjs";
import { createNavigation } from "./app/navigation.mjs";
import { bindProjects } from "./app/projects.mjs";
import { bindPageEvents } from "./app/page-events.mjs";

// macOS can deny native banners. Keep background notices until this window regains focus.
if (window.batonDesktop?.onNoticeFallback) {
  const pending = [];
  let timer;
  const present = () => {
    if (timer || !pending.length || !document.hasFocus() || document.hidden) return;
    const notice = pending.shift();
    toast(notice.title + ' · ' + notice.body, false, {
      label:$t("查看"), open:()=>window.batonDesktop.openNotice(notice.id)
    });
    timer = setTimeout(() => {timer = null;present();},3700);
  };
  window.batonDesktop.onNoticeFallback(notice=>{
    if (pending.length >= 32) pending.shift();
    pending.push(notice);present();
  });
  window.addEventListener('focus',present);
  document.addEventListener('visibilitychange',present);
}

const lanes = createTaskLanes({
  api, loadVendor, onAction: (...args) => collaboration.handleLaneAction(...args), canRecover: laneRecovery,
  isCurrent: id => state.currentView === 'workspace' && state.selectedRunId === id && workspaceView(id).tab === 'collaboration' && workspaceView(id).collabView === 'lanes',
});

const communicationUI = createCommunicationUI({ api, openFilePreview: openMessageFilePreview, notify: toast, confirmDialog,
  renderAvatar: (agent, className = '') => html`<span class="agent-card-avatar ${roleColor(agent)} ${className}" aria-hidden="true">${initialsOf(agent)}</span>`,
  renderConsole: (stream, result, agent) => {
    if (result.refresh) for (const cache of [consoleContentCache, promptSnapshotCache]) for (const key of cache.keys()) if (key.startsWith(result.basePath + '/')) cache.delete(key);
    renderChatStream(result.events.map(event => ({ ...event, contentBase: result.basePath })), agent, { stream, runId: null, traces: result.traces.map(trace => ({
      ...trace, contentBase: result.basePath })), boundary: result.boundary, historical: result.historical, hasMore: result.hasMore, showEmpty: result.showEmpty });
  },
  onRead: () => navigation.refreshNavigation(),
  prepareContent: () => Promise.all([loadVendor("marked"), loadVendor("dompurify")]),
  renderContent: (content, mentions, workspacePath) => formatCommunicationContent(content, { workspacePath, parse: window.marked?.parse, sanitize: window.DOMPurify?.sanitize, mentions }),
  navigate: (id) => { state.selectedChatId = id; navigation.setView("communication"); }
});
session.presentationPreferences = readPreferences();
applyPreferences(document, session.presentationPreferences);
const mcpMarketplaceUI = createMcpMarketplaceUI({api, openModal, closeModal, confirmDialog, toast, actionMenu, headerActions:$('#mcp-marketplace-header-actions')});
const marketplaceUI = createMarketplaceUI({api, openModal, closeModal, confirmDialog, toast, actionMenu, headerActions:$('#marketplace-header-actions')});
const settingsUI = createSettingsUI({
  api, notify: toast, clearInvalid, setInvalid,
  openModal, closeModal, confirmDialog,
  onResetStarted: () => { session.resetRequestActive = true; $("#modal-close").disabled = true; state.eventSource?.close(); communicationUI.unmount(); },
  onResetFailed: () => { session.resetRequestActive = false; $("#modal-close").disabled = false; },
  onDataReset: (next) => { location.replace(next); },
  onWorkspaceSaved: (settings) => { state.settings = settings; },
  navigate: (page) => { state.settingsPage = page; navigation.setView("settings"); },
  getSearchShortcuts: () => session.searchShortcuts,
  setSearchShortcuts: async value => { session.searchShortcuts = await window.batonDesktop.setSearchShortcuts(value); },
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

bindActionMenus();

const automationUI = createAutomationUI({ api, pill, exactTime, toast, catalog: () => state, showWorkflow: (...args) => catalog.workflowDetails(...args),
  showEmployee: member => details.showEmployeeDetail(member),
  headerActions:$('#automations-header-actions'),
  edit: (existing, { draft } = {}) => taskForm.newTaskModal({ automation: true, existing, draft }),
  navigate: id => { state.automationId=id; navigation.setView("automations"); },
  openRun: runId => { state.selectedRunId=runId; state.workspace=null; navigation.setView("workspace"); void workspace.loadWorkspace(runId,{entering:true}); },
  confirmDelete: (item, remove) => { openModal(html`<h2>${$t("删除自动化")}</h2><p>${$t("永久删除「{0}」及全部触发记录和对应任务？正在执行的任务会先终止，此操作无法撤销。",
    [item.title])}</p><div class="form-actions"><button class="ghost-button" data-close-modal>${$t("取消")}</button><button class="danger-button" id="confirm-auto-delete">${$t("删除")}</button></div>`);
    $('#confirm-auto-delete').onclick=async event=>{event.currentTarget.disabled=true;try{await remove();closeModal();}catch(error){toast(error.message,true);
      if($('#confirm-auto-delete'))$('#confirm-auto-delete').disabled=false;}}; }
});

// Navigation can request a refresh; completing a refresh paints the active page.
// Defer these calls, and workspace/console cross-links, until composition is complete.
const details = createWorkspaceDetails({ communicationUI });
const data = createPageData({
  connectEvents: runId => events.connectEvents(runId),
  render: () => navigation.render(),
  automationUI,
});
const catalog = createCatalog({
  loadCatalogReferences: data.loadCatalogReferences,
  refresh: data.refresh,
  loadWorkspace: (runId, options) => workspace.loadWorkspace(runId, options),
  marketplaceUI,
});
const taskForm = createTaskForm({
  loadCatalogReferences: data.loadCatalogReferences,
  refresh: data.refresh,
  runTask: (taskId, options) => taskActions.runTask(taskId, options),
  setView: (view, options) => navigation.setView(view, options),
  automationUI,
});
const taskActions = createTaskActions({
  renderWorkspace: () => workspace.renderWorkspace(),
  refresh: data.refresh,
  newTaskModal: taskForm.newTaskModal,
  setView: (view, options) => navigation.setView(view, options),
  confirmTaskOutgoing: (...args) => collaboration.confirmTaskOutgoing(...args),
  renderCollaboration: (...args) => collaboration.renderCollaboration(...args),
  loadCollaboration: (runId, options) => collaboration.loadCollaboration(runId, options),
  loadWorkspace: (runId, options) => workspace.loadWorkspace(runId, options),
});
const collaboration = createCollaboration({
  lanes,
  ...taskActions,
  renderWorkspace: () => workspace.renderWorkspace(),
  loadWorkspace: (runId, options) => workspace.loadWorkspace(runId, options),
  openCollaborationTurn: (traceId, messageId) => workspace.openCollaborationTurn(traceId, messageId),
});
const workspace = createWorkspace({
  syncActionButtons: taskActions.syncActionButtons,
  lanes, ...details, ...collaboration,
  connectEvents: runId => events.connectEvents(runId),
  render: () => navigation.render(),
});
const events = createLiveEvents({
  refreshDirectory: data.refreshDirectory,
  refreshNavigation: () => navigation.refreshNavigation(),
  ...workspace, communicationUI, automationUI,
});
const navigation = createNavigation({
  lanes, editTaskDraft:taskActions.editTaskDraft, refresh: data.refresh, ...catalog, ...taskForm, ...workspace,
  communicationUI, mcpMarketplaceUI, marketplaceUI, settingsUI, automationUI,
});
onMarkdownReady(workspace.renderWorkspace);
bindProjects(data.refreshDirectory);
bindPageEvents({ ...data, ...details, ...catalog, ...taskForm, ...taskActions, ...collaboration, ...workspace, ...navigation, communicationUI });

/* ---------- 初始化：骨架屏 → bootstrap → 渲染 ---------- */
/** Initialize the shell, bootstrap the route and schedule visible-page refreshes. */
async function init() {
  // The static shell is translated once; dynamic views translate at render time.
  if (window.batonDesktop && window.navigator?.platform?.startsWith("Mac")) {
    document.documentElement.setAttribute("data-mac-titlebar", "");
  }
  localizeStatic(document.body);
  if (session.searchShortcuts) {
    const button = $('[data-command-palette]');
    button.querySelector('kbd').textContent = '⌘⇧K';
    button.title = button.getAttribute('aria-label') + ' ⌘⇧K';
  }
  if (location.pathname === "/settings") history.replaceState({}, "", "/settings/general");
  if (location.pathname === "/") history.replaceState({}, "", "/tasks");
  api("/api/auth/session").then(account => {
    createAppUpdateReminder(window.batonDesktop, () => { state.settingsPage = "updates"; navigation.setView("settings"); });
    $("#account-name").textContent = account.username;
    $(".user-card .user-avatar").textContent = initialsOf({ name: account.username });
  }).catch(() => {});
  setInterval(() => { if (!session.resetRequestActive) api("/api/auth/session").catch(() => {}); }, 60000);
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
  const days = ["日", "一", "二", "三", "四", "五", "六"];
  const now = new Date();
  $("#hero-date").textContent = currentLocale() === "zh-CN"
    ? `${now.toLocaleDateString("zh-CN", { month: "long", day: "numeric" })} · 星期${days[now.getDay()]}`
    : now.toLocaleDateString(intlLocale(), { month: "long", day: "numeric", weekday: "long" });
  const statSkeleton = html`<div class="stat-card"><div class="skeleton" style="width:60px;height:10px">·</div><div class="skeleton"
    style="width:44px;height:26px;margin-top:10px">·</div><div class="skeleton" style="width:110px;height:9px;margin-top:9px">·</div></div>`;
  setHtml($("#stats-grid"), html`${Array(4).fill(statSkeleton)}`);
  $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === (state.currentView === "workspace" ? "tasks" : state.currentView)));
  $$(".view").forEach((item) => item.classList.toggle("active", item.id === `${state.currentView}-view`));
  if(state.currentView==='tasks'){const key=state.taskChip==='archived'?'archive':'tasks';state.directoryStatus={[key]:{loading:true,error:null}};}
  navigation.render();
  const initialData = data.refresh();
  setInterval(navigation.refreshNavigation, 5000);
  // Reconcile a bounded tail after sleeps or missed SSE records without clearing the reader.
  const reconcileConsole = () => {
    if (document.visibilityState === 'hidden' || state.currentView !== 'workspace' || !workspaceView().consoleOpen || !state.selectedAgentId) return;
    const page = consolePage(state.selectedRunId, state.selectedAgentId);
    if (page.loaded && !page.loading && !page.retryOptions?.older && !page.retryOptions?.reset) void workspace.loadConsolePage(state.selectedRunId, state.selectedAgentId);
  };
  setInterval(reconcileConsole, 5000);
  let recoveryTimer;
  function recoverVisiblePage() {
    if (document.visibilityState === 'hidden' || recoveryTimer) return;
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      reconcileConsole();
      events.refreshWorkspaceTopics(['tasks','chats','chat-console','automations']);
    }, 100);
  }
  document.addEventListener('visibilitychange', recoverVisiblePage);
  window.addEventListener('focus', recoverVisiblePage);
  window.addEventListener('online', recoverVisiblePage);
  if (state.currentView === "workspace" && state.selectedRunId) await Promise.all([initialData, workspace.loadWorkspace(state.selectedRunId, { quiet: true })]);
  else if (state.currentView === "workspace") workspace.renderWorkspace();
}
init();
