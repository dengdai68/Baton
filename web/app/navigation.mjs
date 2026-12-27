import { html, setHtml } from "../html.mjs";
// Navigation, page mounting, notification counts and keyboard command palette.
import { $t } from "/client/i18n.mjs";
import { disposeManualGraphs, disposeWorkflowGraphs } from "../manual-graphs.mjs";
import { NAVIGATION } from "../preferences.mjs";
import { closeFloatingLists } from "../floating-list.mjs";
import { rememberCollaboration, state, consolePages, workspaceView, session } from "./state.mjs";
import { $, $$, statusTone, renderTitleCount } from "./components.mjs";
import { api } from "./api.mjs";
import { openModal, closeModal } from "./dialogs.mjs";
import { refreshInbox, renderInbox } from "./inbox.mjs";
import { renderOverview } from "./overview.mjs";
import { STATUS_TEXT } from "/client/console-projections.mjs";
import { renderProjects } from "./projects.mjs";
import { renderTasks, taskGroupOrder } from "./tasks.mjs";
import { renderManual } from "./manual.mjs";
import { consoleContentCache, promptSnapshotCache } from "./console-content.mjs";
import { releaseMediaPreview, rememberDirectoryReading, rememberDiffReading } from "./files.mjs";

/** Wire navigation, page mounting, notification counts and keyboard command palette. */
export function createNavigation({ lanes, refresh, communicationUI, mcpMarketplaceUI, marketplaceUI, settingsUI, renderTeams, renderWorkflows, renderAgents, renderRoles, renderWorkspace, newTaskModal,
  workflowModal, newAgentModal, newTeamModal, loadWorkspace, editTaskDraft, automationUI }) {
  // Keep the same tab buttons when the extension directory remounts its toolbar.
  const catalogTabs = $$(".catalog-tabs");
  /* ---------- 壳层 ---------- */
  /** Update the breadcrumb, page header actions and sidebar counts. */
  function renderShell() {
    $$('[data-header-view]').forEach(host => { host.hidden = host.dataset.headerView !== state.currentView; });
    const count = state.navigationNotifications?.taskAttentionCount ?? 0;
    // The rail counts all projects. The directory filter counts just the current scope.
    const badge = $("#nav-task-count");
    badge.textContent = count > 99 ? "99+" : count;
    badge.hidden = !count;
    badge.title = $t("{0} 项待你处理", [count]);
    badge.setAttribute("aria-label", badge.title);
    const unread = state.navigationNotifications?.communicationUnreadCount ?? state.communicationUnreadCount ?? 0;
    $("#nav-communication-count").textContent = unread > 99 ? "99+" : unread;
    $("#nav-communication-count").hidden = !unread;
    $("#nav-communication-count").setAttribute("aria-label", $t("{0} 条未读消息", [unread]));
    const names = { inbox: $t("待我处理"), overview: $t("总览"), tasks: $t("任务"), automations: $t("自动化"), teams: $t("团队"), workflows: $t("工作流"), agents: $t("数字员工"), roles: $t("角色"), manual: $t("开发手册"),
      workspace: $t("任务空间"), settings: $t("设置"), marketplace: $t("插件"), "mcp-marketplace": "MCP" };
    $("#breadcrumb-current").textContent = state.currentView === "communication" ? $t("沟通") : names[state.currentView];
    const group = ["teams","roles","agents"].includes(state.currentView) ? "agents"
      : ["marketplace","mcp-marketplace"].includes(state.currentView) ? "marketplace" : null;
    for (const tabs of catalogTabs) {
      tabs.hidden = tabs.dataset.tabs !== group;
      for (const button of tabs.querySelectorAll("[data-goto]"))
        button.setAttribute("aria-pressed", String(button.dataset.goto === state.currentView));
    }
    if (group) {
      $("#breadcrumb-current").textContent = group === "agents" ? names.agents : $t("扩展");
      const parent = document.querySelector(`.sidebar [data-view="${group}"]`);
      parent?.classList.add("active");
      parent?.setAttribute("aria-current", "page");
    }
    renderProjects();
    const icon = $("#topbar-icon");
    if (icon?.dataset) icon.dataset.viewIcon = group || state.currentView;
    renderTitleCount();
  }

  let navigationRequest = null;
  /** Refresh attention counts while the window is visible. */
  async function refreshNavigation() {
    if (session.resetRequestActive || document.visibilityState === "hidden" || navigationRequest) return;
    const connectionOnly = !state.businessReady;
    navigationRequest = api(connectionOnly ? '/api/bootstrap?view=connection' : '/api/notifications');
    try { const result = await navigationRequest; if(connectionOnly)state.businessReady = result.businessReady;else state.navigationNotifications = result; renderShell();
      if(state.currentView==='inbox' && !$('#modal-backdrop').open && await refreshInbox())renderInbox(); }
    catch { /* Keep the last confirmed count until the next visible poll. */ }
    finally { navigationRequest = null; }
  }

  /** Switch the active route and dispose resources owned by the previous page. */
  function setView(view, { replace = false, taskArchiveView = state.taskArchiveView } = {}) {
    $("#console-panel[open]")?.close();
    if (view === "workspace" && state.selectedRunId) {
      const reading = workspaceView();
      if (state.currentView !== "workspace") reading.collaborationRestore = reading.collaborationScroll;
      reading.consoleOpen = false;
      state.workspaceError = null;
      state.workspace = reading.snapshot || null;
    }
    const previous = document.querySelector('.view.active');
    if (previous) previous.readingTop = window.scrollY;
    ++session.refreshRequest;++session.directoryRequest;clearTimeout(session.directoryTimer);
    closeFloatingLists(document);
    if(view!=='workspace' && state.currentView==='workspace'){
      const reading = workspaceView();
      const list = $('#collaboration-panel .human-message-list');
      rememberCollaboration(reading,list);
      const media = $('#working-directory-panel [data-media-preview]');
      media?.querySelector('audio, video').pause();
      rememberDirectoryReading(reading);
      rememberDiffReading(reading);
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
    if (view === "tasks") {
      state.taskArchiveView = Boolean(taskArchiveView);
      if (state.taskArchiveView) {
        state.taskChip = 'archived';
        if (state.taskSearch.status === 'all') state.taskSearch.status = 'archived';
      } else {
        if (state.taskChip === 'archived') state.taskChip = 'all';
        if (state.taskSearch.status === 'archived') state.taskSearch.status = 'all';
      }
      const key=state.taskArchiveView?'archive':'tasks';
      const items=state.directoryPages?.[key]?.items;
      if (items) {
        // Keep row actions bound to the same projection even before a refresh resolves.
        state.tasks=items;
        state.runs=items.flatMap(task=>task.runs||[]);
      }
      state.directoryStatus ||= {};
      state.directoryStatus[key]={loading:true,error:null};
    }
    const path = view === "workspace" && state.selectedRunId ? `/runs/${encodeURIComponent(state.selectedRunId)}`
      : view === "automations" ? "/automations" + (state.automationId ? "/" + encodeURIComponent(state.automationId) : "")
      : view === "communication" ? "/communication" + (state.selectedChatId ? "/" + encodeURIComponent(state.selectedChatId) : "")
      : view === "settings" ? `/settings/${state.settingsPage}`
      : view === "manual" ? `/manual/${state.manualPage}` : `/${view}`;
    if (location.pathname !== path) history[replace ? "replaceState" : "pushState"]({}, "", path);
    const navFor = view === "workspace" ? (state.workspace?.run.task.kind === "automation" ? "automations" : "tasks") : view; /* 任务空间从任务进入，高亮任务 */
    $$(".nav-item").forEach((item) => {
      const active = item.dataset.view === navFor;
      item.classList.toggle("active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });
    $$(".view").forEach((item) => item.classList.toggle("active", item.id === `${view}-view`));
    render();
    if (view !== "workspace" && view !== "communication") refresh({ quiet: true, entering: true });
    window.scrollTo({ top: document.querySelector('.view.active')?.readingTop || 0 });
  }

  async function searchDirectoryEntries(mode, current) {
    const tasks = mode === 'tasks';
    const rows = [];
    let page = 1, result;
    do {
      result = await api(tasks ? `/api/tasks?archived=false&pageSize=100&page=${page}` : `/api/communications?page=${page}`);
      if (!current()) return [];
      rows.push(...(tasks ? result.tasks : result.conversations));
      page++;
    } while (page <= result.totalPages);
    const rank = tasks ? item => taskGroupOrder(item.status) : item => item.unreadCount > 0 ? 0 : 1;
    return rows.sort((a,b) => rank(a) - rank(b) || (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.id.localeCompare(b.id))
      .map(item => ({
        label: tasks ? item.title : item.name,
        view: tasks ? 'tasks' : 'communication',
        chat: tasks ? null : communicationUI.conversationSummary(item),
        status: tasks ? item.status : null,
        run: () => {
          if (!tasks) { state.selectedChatId = item.id; setView('communication'); return; }
          const run = item.runs?.[0];
          if (!run) { setView('tasks', {taskArchiveView:false}); return editTaskDraft(item.id); }
          state.selectedAgentId = null;
          state.workspace = null;
          state.selectedRunId = run.id;
          setView('workspace');
          return loadWorkspace(run.id,{entering:true});
        }
      }));
  }

  /** List available actions and wire search, selection and activation. */
  function openCommandPalette(mode = 'commands') {
    const directory = mode !== 'commands';
    const title = mode === 'tasks' ? $t("搜索任务") : mode === 'chats' ? $t("搜索会话") : $t("搜索或执行命令");
    let commands = [
      {label:$t("新建任务"),group:$t("快速操作"),run:()=>newTaskModal()}, {label:$t("新建自动化"),group:$t("快速操作"),run:()=>newTaskModal({automation:true})},
      {label:$t("发起沟通"),group:$t("快速操作"),run:()=>{setView('communication');communicationUI.newConversation();}},
      {label:$t("创建数字员工"),group:$t("快速操作"),run:()=>newAgentModal()}, {label:$t("创建团队"),group:$t("快速操作"),run:()=>newTeamModal()}, {label:$t("新建工作流"),group:$t("快速操作"),run:()=>workflowModal()},
      ...NAVIGATION.filter(item=>!['manual'].includes(item.id)).map(item=>({label:item.label, group:$t("跳转"), view:item.id, run:()=>setView(item.id)})),
      {label:$t("设置"),group:$t("跳转"),view:'settings',run:()=>setView('settings')}];
    commands.push({label:document.documentElement.hasAttribute('data-sidebar-collapsed')?$t("展开侧栏"):$t("收起侧栏"),group:$t("显示"),run:toggleSidebar});
    if (directory) commands = [];
    else if (session.searchShortcuts) commands.unshift(
      {label:$t("搜索任务"), group:$t("跳转"), view:'tasks', run:()=>openCommandPalette('tasks')},
      {label:$t("搜索会话"), group:$t("跳转"), view:'communication', run:()=>openCommandPalette('chats')}
    );
    openModal(html`<h2>${title}</h2><div class="command-query-wrap"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="11" cy="11"
      r="7"/><path d="m20 20-4-4"/></svg><input id="command-query" type="search" aria-label="${directory ? title : $t("搜索命令")}" placeholder="${directory ? title : $t("输入页面或操作名称…")}" autocomplete="off"></div><div id="command-results"
      role="listbox" aria-label="${$t("命令")}"></div><p class="field-hint"><kbd>↑</kbd><kbd>↓</kbd> ${$t("选择")} · <kbd>Enter</kbd> ${$t("打开")} · <kbd>Esc</kbd> ${$t("关闭")}</p>`);
    $('#modal-content').closest('.modal').classList.add('command-dialog');
    const input = $('#command-query'), results = $('#command-results');
    // Command labels are translated; key the shortcut hints by the same wording.
    const hints = { [$t("搜索任务")]:session.searchShortcuts?.tasks, [$t("搜索会话")]:session.searchShortcuts?.chats, [$t("新建任务")]:'C', [$t("新建自动化")]:'⇧C', [$t("发起沟通")]:'M', [$t("任务")]:'G T', [$t("数字员工")]:'G E', [$t("设置")]:'⌘,' };
    const hintMarkup = label => { const hint = hints[label]; return hint ? hint.split(' ').map(key => html`<kbd>${key}</kbd>`) : ''; };
    let matches = commands, index = 0, message = directory ? $t("加载中…") : "";
    function paint() { setHtml(results, html`${matches.length ? matches.map((item,
      i)=>html`${!directory && (i === 0 || matches[i-1].group !== item.group) ? html`<p class="command-group">${item.group}</p>` : ''}<button type="button" role="option" aria-selected="${String(i===
      index)}" data-command-index="${i}">
        ${item.chat ? item.chat.avatar : html`<span class="command-icon ${item.view ? 'nav-icon' : ''}" ${item.view ? html`data-view="${item.view}"` : ''} aria-hidden="true">${item.view
        ? '' : html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 5v14M5 12h14"/></svg>`}</span>`}
        <span class="command-title">${item.label}</span>
        ${item.chat ? html`<small class="command-preview">${item.chat.preview}</small>${item.chat.unread}`
          : directory ? html`<span class="command-status" data-status-tone="${statusTone(item.status)}">${STATUS_TEXT[item.status] || item.status}</span>`
          : html`<small>${hintMarkup(item.label) || item.group}</small>`}</button>`) : html`<p class="field-hint">${message || (directory ? $t("没有匹配结果") : $t("没有匹配的命令"))}</p>`}`); }
    const run = i => {const command=matches[i]; if(command){closeModal();command.run();}};
    input.oninput=()=>{matches=commands.filter(item=>item.label.toLowerCase().includes(input.value.trim().toLowerCase())); index=0; paint();};
    input.onkeydown=event=>{if(event.isComposing || event.keyCode === 229)return; if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();index=(index+(event.key==='ArrowDown'?1:-1)+matches.length)%Math.max(matches.length,1);paint();
      results.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});} if(event.key==='Enter'){event.preventDefault();run(index);}};
    results.onclick=event=>{const button=event.target.closest('[data-command-index]');if(button)run(Number(button.dataset.commandIndex));};
    paint(); input.focus();
    if (directory) searchDirectoryEntries(mode, () => input.isConnected).then(entries => {
      if (!input.isConnected) return;
      commands = entries;
      message = "";
      input.oninput();
    }).catch(error => { if (input.isConnected) { message = error.message; paint(); } });
  }
  /** Toggle sidebar density and update the accessible button label. */
  function toggleSidebar() {
    const collapsed = document.documentElement.toggleAttribute('data-sidebar-collapsed');
    const button = $('[data-toggle-sidebar]');
    button.setAttribute('aria-label',collapsed ? $t("展开侧栏") : $t("收起侧栏"));
    button.title = $t("{0}侧栏 ⌘\\", [collapsed ? $t("展开") : $t("收起")]);
  }

  /** Mount the active page and synchronize the shell counts. */
  function render() {
    renderShell();
    const views = { inbox: renderInbox, overview: renderOverview, tasks: renderTasks, teams: renderTeams, workflows: renderWorkflows, agents: renderAgents, roles: renderRoles, manual: renderManual,
      workspace: renderWorkspace };
    if (state.currentView === "automations") automationUI.mount($("#automations-root"),state.automationId,session.automationVersion+session.taskVersion+session.dataVersion);
    if (state.currentView === "communication") communicationUI.mount($("#communication-root"), state, state.selectedChatId, session.chatVersion);
    if (state.currentView === "settings") settingsUI.mount($("#settings-root"), state.settingsPage);
    if (state.currentView === "mcp-marketplace") mcpMarketplaceUI.mount($("#mcp-marketplace-root"));
    if (state.currentView === "marketplace") marketplaceUI.mount($("#marketplace-root"));
    views[state.currentView]?.();
    const tabs = catalogTabs.find(node => !node.hidden);
    const toolbar = tabs && $(".view.active .directory-toolbar");
    if (toolbar && tabs.parentNode !== toolbar) toolbar.prepend(tabs);
  }

  return { refreshNavigation, setView, openCommandPalette, toggleSidebar, render };
}
