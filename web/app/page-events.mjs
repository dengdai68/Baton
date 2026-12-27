import { html, setHtml } from "../html.mjs";
// Delegated renderer interactions, keyboard shortcuts and history navigation.
import { observeConsoleContent } from "./console-content.mjs";
import { $t } from "/client/i18n.mjs";
import { fitManualGraph, fitWorkflowGraph, formatWorkflowGraph, resetWorkflowGraph, zoomWorkflowGraph, zoomManualGraph } from "../manual-graphs.mjs";
import { showTaskMentions } from "./collaboration.mjs";
import { handleMentionKey, insertComposerLineBreak, keepCaretOutsideMention, selectMentionForDeletion, skipMentionWithArrow } from "../communication.js";
import { createFloatingList, closeFloatingList, closeFloatingLists } from "../floating-list.mjs";
import { mentionables, workflowDisplay, workspaceAgents } from "/client/console-projections.mjs";
import { routeFromLocation, state, session, consolePage, workspaceView, runOfTask } from "./state.mjs";
import { $, toast, $$, renderTitleCount } from "./components.mjs";
import { api } from "./api.mjs";
import { closeModal, modalAllowsLightDismiss, confirmDialog } from "./dialogs.mjs";
import { refreshInbox, renderInbox } from "./inbox.mjs";
import { renderTasks } from "./tasks.mjs";
import { refreshGitLabels, toggleWorkingChanges, loadMoreWorkingChanges, renderWorkingDirectory, loadWorkingDirectory, downloadWorkingFile, loadWorkingFile, renderWorkingChanges, loadWorkingChanges, loadWorkingDiff } from "./files.mjs";

// A passive reference card: keep focus and every combination with the original handler.
function bindCommandHints() {
  if (!session.searchShortcuts) return;
  const card = document.createElement('aside');
  card.className = 'command-hints';
  card.popover = 'manual';
  card.setAttribute('aria-label', $t("快捷键"));
  document.body.append(card);
  let timer;
  function dismiss() {
    clearTimeout(timer);
    card.hidePopover();
  }
  function show() {
    if (document.hidden || !document.hasFocus()) return;
    const modal = $('#modal-backdrop').open;
    const rows = [];
    if (!modal || $('#command-query')) {
      rows.push([$t("搜索任务"), session.searchShortcuts.tasks], [$t("搜索会话"), session.searchShortcuts.chats],
        [$t("搜索或执行命令"), '⌘⇧K']);
    }
    if (!modal) {
      rows.push([document.documentElement.hasAttribute('data-sidebar-collapsed') ? $t("展开侧栏") : $t("收起侧栏"), '⌘\\']);
      if (state.currentView === 'workspace') rows.push([$t("任务详情"), '⌘I']);
    }
    rows.push([$t("设置"), '⌘,']);
    setHtml(card, html`<header><strong>${$t("快捷键")}</strong><small>${$t("松开 ⌘ 收起")}</small></header>
      <dl>${rows.map(([label, keys]) => html`<div><dt>${label}</dt><dd>${Array.from(keys, key => html`<kbd>${key}</kbd>`)}</dd></div>`)}</dl>`);
    card.showPopover();
  }
  window.addEventListener('keydown', event => {
    if (event.key !== 'Meta' || event.shiftKey || event.altKey || event.ctrlKey || event.isComposing) return dismiss();
    if (!event.repeat) {
      clearTimeout(timer);
      timer = setTimeout(show, 1000);
    }
  }, true);
  window.addEventListener('keyup', event => {
    if (event.key === 'Meta' || !event.metaKey) dismiss();
  }, true);
  window.addEventListener('blur', dismiss);
  window.addEventListener('pagehide', dismiss);
  document.addEventListener('visibilitychange', dismiss);
  document.addEventListener('pointerdown', dismiss, true);
}

/** Wire delegated renderer interactions, keyboard shortcuts and history navigation. */
export function bindPageEvents({ directoryResources, refreshDirectory, queryDirectorySoon, refresh, communicationUI, setView, openCommandPalette, toggleSidebar, renderTeams, renderWorkflows,
  workflowDetails, renderAgents, renderRoles, directoryDetail, roleModal, newRoleModal, showEmployeeDetail, renderWorkspace, openCollaborationTurn, loadConsolePage, detailsTab, loadCollaboration, loadWorkspace,
  runTask, editTaskDraft, sendInstruction, openCompletionModal, retryScheduledWorkspace, retryFailedWorkspace, retryFailedOrchestration, openDeleteTaskModal, openTerminateModal, pauseWorkspaceRun,
  resumeWorkspaceRun, stopWorkspaceTrace, newTaskModal, workflowModal, agentModal, newAgentModal, configurationDeletionModal, editTaskMembers, teamModal, newTeamModal }) {
  /* ---------- 全局交互 ---------- */
  bindCommandHints();
  window.setInterval(refreshGitLabels, 5000);
  window.addEventListener("focus", () => refreshGitLabels(true));
  document.addEventListener("visibilitychange", refreshGitLabels);
  document.addEventListener("toggle", event => {
    const folder=event.target;
    if (folder.isConnected && folder.hasAttribute?.('data-diff-directory')) toggleWorkingChanges(folder);
    if(folder.isConnected && folder.hasAttribute?.('data-directory-path')){
      const path=folder.dataset.directoryPath,view=workspaceView();view.directoryOpen[path]=folder.open;
      if(folder.open && !view.directoryPages?.[path])void loadWorkingDirectory(state.selectedRunId,{path});
    }
    if (folder.matches?.('[data-diff-directory], [data-directory-path]')) refreshGitLabels();
    const stream = event.target.closest?.('#trace-stream, [data-communication-stream]');
    if (stream) observeConsoleContent(stream);
  }, true);

  // Modules (marketplace, automations) publish counts on their view; keep the titlebar in step.
  const titleCountObserver = new MutationObserver(renderTitleCount);
  for (const view of document.querySelectorAll("main.main-content > .view")) titleCountObserver.observe(view, { attributes: true, attributeFilter: ["data-title-count", "class"] });
  $("#agents-role-filter").addEventListener("change", () => { state.listPages.agents = 1; queryDirectorySoon(); });
  $("#agents-team-filter").addEventListener("change", () => { state.listPages.agents = 1; queryDirectorySoon(); });
  $("#agents-search").addEventListener("input", () => {
    state.listPages.agents = 1;
    queryDirectorySoon();
  });
  for (const [key, render] of [["teams", renderTeams], ["workflows", renderWorkflows], ["roles", renderRoles]]) $("#" + key + "-search").addEventListener("input", () => {
    state.listPages[key] = 1;
    queryDirectorySoon();
  });
  /** Apply task filter edits and request the first matching page. */
  function queryTaskDirectory() {
    const fields = new FormData($('#task-search-form'));
    state.taskSearch = { name:String(fields.get('name') || ''), status:String(fields.get('status') || 'all'), workflow:String(fields.get('workflow') || 'all') };
    const archiveView = state.taskSearch.status === 'archived';
    state.taskArchiveView = archiveView;
    if (archiveView) state.taskChip = 'archived';
    else if (state.taskChip === 'archived') state.taskChip = 'all';
    state.listPages[archiveView ? 'archive' : 'tasks'] = 1;
    queryDirectorySoon();
  }
  document.addEventListener('input', event => {
    if (event.target.matches('#task-search-form input[name=name]')) queryTaskDirectory();
  });
  document.addEventListener('change', event => {
    if (!event.target.matches('#task-search-form select')) return;
    if (event.target.name === 'status') {
      state.taskChip = event.target.value === 'archived' ? 'archived' : 'all';
      state.taskArchiveView = event.target.value === 'archived';
    } else if (state.taskChip !== 'archived') state.taskChip = 'all';
    queryTaskDirectory();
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
    if ((target = el('a[data-task-file-path]'))) {
      event.preventDefault();
      const { taskFilePath:path, taskRun:runId } = target.dataset;
      if (target.closest('.completion-review')) closeModal();
      const entering = state.currentView !== 'workspace' || state.workspace?.run.id !== runId;
      if (entering) {
        state.selectedRunId = runId;
        state.workspace = null;
      }
      const view = workspaceView(runId);
      const alreadyOpen = view.tab === 'directory';
      view.tab = 'directory';
      view.detailsByTab ||= {};
      view.detailsByTab[detailsTab(view)] = false;
      if (!path.startsWith('/')) {
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i++) view.directoryOpen[parts.slice(0,i).join('/')] = true;
      }
      // Entering Files refreshes the tree and loads its selected file once.
      ++view.fileRequest;
      view.selectedPath = path;
      view.sourcePath = null;
      view.filePreview = {loading:true};
      if (entering || !alreadyOpen) view.directoryAt=0;
      if (entering) {
        setView('workspace');
        return loadWorkspace(runId,{entering:true});
      }
      renderWorkspace();
      if (alreadyOpen) return loadWorkingFile(runId, path);
      return;
    }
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
      const archived = target.dataset.taskChip === 'archived';
      state.taskChip = archived ? 'archived' : target.dataset.taskChip;
      state.taskSearch.status = archived ? 'archived' : 'all';
      $('#task-search-form select[name=status]').value = state.taskSearch.status;
      state.listPages[archived ? 'archive' : 'tasks'] = 1;
      return setView('tasks', {taskArchiveView:archived});
    }
    if ((target = el('[data-clear-task-filters]'))) {
      state.taskChip = 'all';
      state.taskSearch = { name:'', status:'all', workflow:'all' };
      state.listPages.tasks = 1;
      $('#task-search-form input[name=name]').value = '';
      $('#task-search-form select[name=status]').value = 'all';
      $('#task-search-form select[name=workflow]').value = 'all';
      setView('tasks', {taskArchiveView:false});
      $('[data-task-chip="all"]')?.focus();
      return;
    }
    if ((target = el('[data-task-layout]'))) { state.taskLayout=target.dataset.taskLayout; renderTasks(); return; }
    if ((target = el('[data-command-palette]'))) return openCommandPalette();
    if ((target = el('[data-toggle-sidebar]'))) return toggleSidebar();
    if ((target = el('[data-inbox-view]'))) { state.inboxReceipt = null; state.inboxView = target.dataset.inboxView; state.inboxSelection = null; void refreshInbox().then(renderInbox); return; }
    if ((target = el('[data-inbox-page]'))) { state.inboxPages ||= {}; state.inboxPages[target.dataset.inboxStatus] = Number(target.dataset.inboxPage); void refreshInbox().then(renderInbox); return; }
    if ((target = el('[data-inbox-select]'))) { state.inboxReceipt = null; state.inboxSelection = target.dataset.inboxSelect; renderInbox(); return; }
    if ((target = el('[data-inbox-retry]'))) { void refreshInbox().then(renderInbox); return; }
    if ((target = el('[data-inbox-confirm]'))) { const runId=target.dataset.inboxConfirm; target.disabled=true; void api(`/api/runs/${encodeURIComponent(runId)}/workspace?view=compact`).then(
      workspace=>{if(target.isConnected && state.currentView==='inbox' && !$('#modal-backdrop').open)openCompletionModal(runId,workspace);}).catch(error=>toast(error.message,true)).finally(()=>{
      if(target.isConnected)target.disabled=false;}); return; }
    if ((target = el('[data-agent-detail]'))) { const agent = state.agents.find(item => item.id === target.dataset.agentDetail); if(agent)void showEmployeeDetail(agent,{drawer:true}); return; }
    if ((target = el('[data-employee-layout]'))) { state.employeeLayout=target.dataset.employeeLayout;renderAgents();return; }
    if ((target = el('[data-clear-agent-filters]'))) {
      $('#agents-search').value = '';
      $('#agents-role-filter').value = '';
      $('#agents-team-filter').value = '';
      state.listPages.agents = 1;
      $('#agents-search').focus();
      queryDirectorySoon();
      return;
    }
    if ((target = el('[data-agent-status]'))) { const button=target;button.disabled=true;void api(`/api/agents/${encodeURIComponent(button.dataset.agentStatus)}`,{method:'PUT',body:JSON.stringify({
      status:button.dataset.status})}).then(async()=>{toast(button.dataset.status==='active'?$t("员工已启用。"):$t("员工已停用。"));await refresh();}).catch(error=>toast(error.message,true)).finally(()=>{
      if(button.isConnected)button.disabled=false;});return; }
    if ((target = el('[data-retry-directory]'))) return refresh({quiet:false});
    if ((target = el("[data-pagination] [data-page]"))) { const key = target.closest("[data-pagination]").dataset.pagination; state.listPages[key] = Number(target.dataset.page);
      if(directoryResources[key]||key==="archive")refreshDirectory({paint:true}).catch(error=>toast(error.message,true)); return; }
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
    if ((target = el(".nav-item[data-view]"))) {
      if (target.dataset.view === "automations") state.automationId = null;
      return setView(target.dataset.view, {
        taskArchiveView: target.dataset.view === "tasks" ? false : state.taskArchiveView
      });
    }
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
      if(action==='format'){const button=target;button.disabled=true;void formatWorkflowGraph(scope,key).catch(error=>toast(error.message,true)).finally(()=>{if(button.isConnected)button.disabled=
        false;});return;}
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
    if ((target = el('[data-role-detail],[data-team-detail]'))) {
      const role = target.dataset.roleDetail;
      const kind = role ? 'roles' : 'teams';
      const item = state.directoryPages?.[kind]?.items.find(row=>row.id===(role || target.dataset.teamDetail));
      return item ? directoryDetail(kind,item) : toast(role?$t("角色不存在，请刷新列表。"):$t("团队不存在。"),true);
    }
    if ((target = el("[data-edit-role]"))) {
      const role = state.directoryPages?.roles?.items.find((item) => item.id === target.dataset.editRole);
      return role ? roleModal(role) : toast($t("角色不存在，请刷新列表。"), true);
    }
    if ((target = el('[data-clone-role]'))) { const role=state.directoryPages?.roles?.items.find(item=>item.id===target.dataset.cloneRole);return role?roleModal(null,{draft:{...role,name:$t("{0} 副本",
      [role.name])}}):toast($t("角色不存在，请刷新列表。"),true); }
    if ((target = el("[data-delete-role]"))) return configurationDeletionModal("role", target.dataset.deleteRole);
    if ((target = el("[data-edit-agent]"))) {
      const agent = state.directoryPages?.agents?.items.find((item) => item.id === target.dataset.editAgent);
      return agent ? agentModal(agent) : toast($t("数字员工不存在。"), true);
    }
    if ((target = el('[data-clone-agent]'))) { const agent=state.directoryPages?.agents?.items.find(item=>item.id===target.dataset.cloneAgent);return agent?agentModal(null,{draft:{
      ...agent,name:$t("{0} 副本", [agent.name])}}):toast($t("数字员工不存在，请刷新列表。"),true); }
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
        .then((accepted) => accepted ? api(`/api/workflow-templates/${workflow.id}`, { method: "DELETE" }).then(async () => { toast($t("工作流已删除。")); await refresh();
          }).catch((error) => toast(error.message, true)) : undefined);
    }
    if ((target = el("[data-close-modal]")) || event.target.id === "modal-close") return closeModal();
    if (event.target.id === "modal-backdrop" && modalAllowsLightDismiss()) return closeModal();
    if (event.target.id === "notify-button") return toast($t("通知中心即将支持。"));
    if ((target = el("#live-indicator"))) return toast(state.eventSource ? $t("当前任务已连接实时同步。") : $t("尚未连接任务实时同步。"));
    if ((target = el("[data-source-chat]"))) { state.selectedChatId=target.dataset.sourceChat; return setView("communication"); }
    if ((target = el("[data-chat-files]"))) {
      state.selectedRunId=target.dataset.chatFiles;
      workspaceView(state.selectedRunId).tab="directory";
      setView("workspace");
      return loadWorkspace(state.selectedRunId,{entering:true});
    }
    if ((target = el("[data-open-run]"))) {
      state.selectedAgentId = null;
      state.selectedRunId = target.dataset.openRun;
      setView("workspace");
      return loadWorkspace(target.dataset.openRun,{entering:true});
    }
    if ((target = el("[data-open-task]"))) {
      const run = runOfTask(target.dataset.openTask);
      state.selectedAgentId = null;
      state.selectedRunId = run?.id || null;
      setView("workspace");
      return run ? loadWorkspace(run.id,{entering:true}) : renderWorkspace();
    }
    if ((target = el("[data-run-task]"))) return runTask(target.dataset.runTask);
    if ((target = el('[data-edit-task]'))) return editTaskDraft(target.dataset.editTask);
    if ((target = el("[data-task-pin]"))) {
      const action = target.dataset.pinned === 'true' ? 'unpin' : 'pin';
      return api(`/api/tasks/${encodeURIComponent(target.dataset.taskPin)}/${action}`,{method:'POST',body:'{}'}).then(() => refresh()).catch(error => toast(error.message,true));
    }
    if ((target = el("[data-archive-task]"))) {
      const task = state.tasks.find((item) => item.id === target.dataset.archiveTask);
      if (!task) return;
      return confirmDialog({ title: $t("归档任务"), message: $t("归档已完成任务「{0}」？它会从默认列表移入归档历史，全部交付记录仍可查看。", [task.title]), confirmLabel: $t("归档任务") })
        .then((accepted) => accepted ? api(`/api/tasks/${task.id}/archive`, { method: "POST", body: "{}" }).then(async () => { toast($t("任务已归档，交付记录已保留。")); await refresh();
          }).catch((error) => toast(error.message, true)) : undefined);
    }
    if ((target = el("[data-unarchive-task]"))) {
      const taskId = target.dataset.unarchiveTask;
      const ordered = $$('#tasks-table [data-unarchive-task]').map(button=>button.dataset.unarchiveTask), index = ordered.indexOf(taskId);
      const nextTaskId = ordered[index + 1] || ordered[index - 1] || null;
      return api(`/api/tasks/${taskId}/unarchive`, { method: "POST", body: "{}" }).then(async () => {
        toast($t("任务已恢复到任务中心。"));
        const refreshed = await refresh();
        if (refreshed === false) return;
        const preferred = nextTaskId && $(`#tasks-table [data-unarchive-task="${nextTaskId}"]`);
        const remaining = $('#tasks-table [data-unarchive-task]');
        (preferred || remaining || $('[data-task-chip="archived"]'))?.focus();
      }).catch((error) => toast(error.message, true));
    }
    if ((target = el("[data-delete-task]"))) return openDeleteTaskModal(target.dataset.deleteTask);
    if ((target = el("[data-task-mention]"))) { const input = $("#instruction-text"); input.focus(); input.setRangeText("@", input.selectionStart, input.selectionEnd, "end");
      input.dispatchEvent(new Event("input", {bubbles:true})); return; }
    if ((target = el("[data-close-task-details]"))) { workspaceView().detailsByTab ||= {}; workspaceView().detailsByTab[detailsTab(workspaceView())] = false; renderWorkspace();
      $("[data-toggle-task-details]")?.focus(); return; }
    if ((target = el("[data-toggle-task-details]"))) { workspaceView().detailsByTab ||= {}; workspaceView().detailsByTab[detailsTab(workspaceView())] = !workspaceView().detailsOpen;
      return renderWorkspace(); }
    if ((target = el("[data-toggle-task-description]"))) { workspaceView().descriptionExpanded = !workspaceView().descriptionExpanded; return renderWorkspace(); }
    if ((target = el("[data-edit-task-members]"))) return editTaskMembers();
    if ((target = el("#run-workspace [data-stop-execution]"))) {
      const runId = state.selectedRunId, traceId = target.dataset.stopExecution, agentId = state.selectedAgentId;
      return stopWorkspaceTrace(runId, traceId).then(stopped => {
        if (stopped && agentId && state.selectedAgentId === agentId && state.selectedRunId === runId && workspaceView(runId).consoleOpen)
          return loadConsolePage(runId, agentId, { reset: true, traceId: consolePage(runId, agentId).traceId });
      });
    }
    if ((target = el("[data-task-member-console], [data-open-task-console]"))) {
      state.selectedAgentId = target.dataset.taskMemberConsole || null;
      const view = workspaceView();
      view.consoleOpen = true;
      view.consoleLatest = true;
      return renderWorkspace();
    }
    if ((target = el("[data-task-member-detail]"))) { const member=workspaceAgents(state.workspace,state.agents).find(a=>a.id===target.dataset.taskMemberDetail);if(member)void showEmployeeDetail({
      ...member,taskRole:member.id===state.workspace.run.manager.id ? "manager" : "member"});return; }
    if ((target = el("[data-task-workflow-details]"))) return workflowDetails(workflowDisplay(state.workspace.run.task.workflowSnapshot), { frozen: true });
    if ((target = el("[data-ws-tab]"))) {
      const view = workspaceView(), mode = target.dataset.wsTab;
      const tab = mode === 'lanes' ? 'collaboration' : target.id === 'directory-mode' ? view.fileTab ?? 'directory' : mode;
      const collabView = mode === 'lanes' ? 'lanes' : 'records';
      if (view.tab === tab && (tab !== 'collaboration' || (view.collabView || 'records') === collabView)) {
        if (target.getAttribute('role') === 'tab') target.focus({ preventScroll: true });
        return;
      }
      view.jumpLatest = false;
      view.tab = tab;
      if (tab === 'collaboration') view.collabView = collabView;
      renderWorkspace();
      if (target.getAttribute('role') === 'tab') document.getElementById(target.id)?.focus({ preventScroll: true });
      if (tab === 'collaboration' && collabView === 'records') return loadCollaboration().catch(error => toast(error.message, true));
      return;
    }
    if ((target = el("[data-reload-workspace]"))) return loadWorkspace();
    if ((target = el('[data-retry-collaboration]'))) return loadCollaboration(undefined,{older:Boolean(workspaceView().collaborationRetryOlder)});
    if ((target = el("[data-load-directory]"))) return loadWorkingDirectory(state.selectedRunId,{path:target.dataset.loadDirectory});
    if ((target = el("[data-more-diff]"))) return loadMoreWorkingChanges(target);
    if ((target = el("[data-load-more-directory]"))) return loadWorkingDirectory(state.selectedRunId,{path:target.dataset.loadMoreDirectory,more:true});
    if ((target = el("[data-console-reset]"))) return loadConsolePage(state.selectedRunId, state.selectedAgentId, { reset: true, traceId: null });
    if ((target = el("[data-console-retry]"))) return loadConsolePage(state.selectedRunId, state.selectedAgentId, consolePage(state.selectedRunId, state.selectedAgentId).retryOptions || {});
    if ((target = el("[data-back-to-tasks]"))) {
      if (state.workspace?.run.task.kind === "automation") {
        state.automationId = state.workspace.run.task.automationId;
        return setView("automations");
      }
      return setView("tasks");
    }
    if ((target = el("[data-open-acceptance-directory]"))) { workspaceView().tab = "directory"; return renderWorkspace(); }
    if ((target = el("[data-working-mode]"))) {
      const view = workspaceView();
      view.sourcePath = target.dataset.workingMode === "source" ? view.selectedPath : null;
      renderWorkingDirectory(state.selectedRunId);
      document.querySelector('#working-directory-panel [data-working-mode]')?.focus({ preventScroll:true });
      return;
    }
    if ((target = el("[data-select-working-file]"))) return loadWorkingFile(state.selectedRunId, target.dataset.selectWorkingFile);
    if ((target = el("[data-download-working-file]"))) return downloadWorkingFile(state.selectedRunId);
    if ((target = el("[data-select-diff]"))) return loadWorkingDiff(state.selectedRunId, target.dataset.selectDiff);
    if ((target = el("[data-diff-layout]"))) { workspaceView().diffLayout = target.dataset.diffLayout; return renderWorkingChanges(state.selectedRunId); }
    if ((target = el("[data-diff-scope]"))) { const view = workspaceView(); view.diffFull = target.dataset.diffScope === 'full'; return view.selectedDiffPath ? loadWorkingDiff(state.selectedRunId,
      view.selectedDiffPath) : renderWorkingChanges(state.selectedRunId); }
    if (el("[data-refresh-changes], [data-refresh-directory]")) refreshGitLabels(true);
    if ((target = el("[data-refresh-changes]"))) return loadWorkingChanges(state.selectedRunId);
    if ((target = el("[data-refresh-directory]"))) return loadWorkingDirectory(state.selectedRunId);
    if ((target = el("[data-collaboration-latest]"))) {
      const view = workspaceView();
      view.collaborationReadingRevision = (view.collaborationReadingRevision || 0) + 1;
      view.jumpLatest = true;
      return loadCollaboration(undefined, { latest: true }).catch(error => toast(error.message, true));
    }
    if ((target = el('[data-clear-reply]'))) { workspaceView().replyToMessageId='';workspaceView().sendRequest=null; renderWorkspace(); $('#instruction-text')?.focus({preventScroll:true}); return; }
    if ((target = el("[data-answer-message]"))) { workspaceView().replyToMessageId = target.dataset.answerMessage;workspaceView().sendRequest=null; renderWorkspace(); $("#instruction-text").focus({
      preventScroll: true }); return; }
    if ((target = el("[data-open-collaboration-trace]"))) { void openCollaborationTurn(target.dataset.openCollaborationTrace, target.dataset.startMessageId); return; }
    if ((target = el("[data-open-acceptance-review]"))) { const trace = state.workspace?.traces.find((item) => item.id === target.dataset.openAcceptanceReview);
      if (!trace) return toast($t("经理交接记录在当前 Run 中不可读取。"), true); state.selectedAgentId = trace.agentId; workspaceView().consoleOpen = true;
      loadConsolePage(state.selectedRunId, trace.agentId, { reset: true, traceId: trace.id }); renderWorkspace(); return; }
    if ((target = el("[data-console-latest]"))) return loadConsolePage(state.selectedRunId, state.selectedAgentId, { reset: true, traceId: null });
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

  /** Names that the task composer treats as `@成员` mentions. */
  function taskMentionNames() {
    return state.workspace ? mentionables(workspaceAgents(state.workspace, state.agents)).map((item) => item.name) : [];
  }
  document.addEventListener("click", (event) => {
    if (event.target.id === "instruction-text") {
      keepCaretOutsideMention(event.target, taskMentionNames());
      showTaskMentions(event.target);
    }
  });

  document.addEventListener("input", event => {
    if (event.target.id !== "instruction-text") return;
    workspaceView().draft = event.target.value;
    showTaskMentions(event.target);
  });
  document.addEventListener("selectionchange", event => {
    if (event.target.id !== "instruction-text" || document.activeElement !== event.target) return;
    const list = $("#mention-list.show");
    if (list) showTaskMentions(event.target, list.querySelector('[aria-selected="true"]')?.dataset.mentionId);
  });
  $("#modal-backdrop").addEventListener('cancel', event => {
    event.preventDefault();
    if (modalAllowsLightDismiss()) closeModal();
  });
  let navigationPrefixAt = 0;
  document.addEventListener("keydown", (event) => {
    if (event.target.closest?.(".console-dialog[open]")) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing && event.target.closest('#task-form')) { event.preventDefault();
      const button=$('#task-form button[value=start]');if(button && !button.disabled)button.click();return; }
    if (event.metaKey && !event.altKey && !event.ctrlKey && !event.isComposing && session.searchShortcuts) {
      const shortcut = '⌘' + (event.shiftKey ? '⇧' : '') + event.key.toUpperCase();
      const mode = Object.keys(session.searchShortcuts).find(key => session.searchShortcuts[key] === shortcut);
      if (mode || shortcut === '⌘⇧K') {
        event.preventDefault();
        if (!$('#modal-backdrop').open || $('#command-query')) openCommandPalette(mode || 'commands');
        return;
      }
    }
    if (!session.searchShortcuts && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.isComposing) {
      event.preventDefault(); if (!$('#modal-backdrop').open) openCommandPalette(); return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === '\\' && !event.isComposing && !$('#modal-backdrop').open) { event.preventDefault(); toggleSidebar(); return; }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'i' && state.currentView === 'workspace' && !$('#modal-backdrop').open) { event.preventDefault();
      $('[data-toggle-task-details]')?.click(); return; }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing && !event.target.closest('input,textarea,select,[contenteditable=true]') && !$('#modal-backdrop').open) {
      if(event.key==='/'){const input=$('.view.active input[type=search]');if(input){event.preventDefault();input.focus();}return;}
      if (event.key.toLowerCase() === 'g') { navigationPrefixAt = Date.now(); return; }
      if (navigationPrefixAt && Date.now() - navigationPrefixAt < 1200) { navigationPrefixAt=0; const view = {t:'tasks',e:'agents'}[event.key.toLowerCase()]; if(view){event.preventDefault();
        setView(view);return;} }
      if(event.key.toLowerCase()==='c'){event.preventDefault();newTaskModal(event.shiftKey?{automation:true}:{});return;}
      if(event.key.toLowerCase()==='m'){event.preventDefault();setView('communication');communicationUI.newConversation();return;}
      if (state.currentView === 'workspace') {
        if (event.key === '3') {
          event.preventDefault();
          const view = workspaceView();
          view.consoleOpen = true;
          view.consoleLatest = true;
          renderWorkspace();
          return;
        }
        const shortcut = { 1: '#collaboration-mode', 2: '#directory-mode', 4: '#lanes-mode' }[event.key];
        if (shortcut) { event.preventDefault(); $(shortcut)?.click(); return; }
        const tabs = event.target.closest('#run-workspace [role="tablist"]');
        if (tabs && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
          const buttons = [...tabs.querySelectorAll('[role="tab"]')], index = buttons.indexOf(event.target);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
            (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
          event.preventDefault(); buttons[next]?.click(); return;
        }
      }
      if(['j','k'].includes(event.key)){const rows=$$('.view.active .task-title-link,.view.active [data-inbox-select],.view.active .employee-card h3 button');
        const index=rows.indexOf(document.activeElement);if(rows.length){event.preventDefault();rows[(index+(event.key==='j'?1:-1)+rows.length)%rows.length].focus();}return;}
    }
    if (event.target.id === "instruction-text" && !event.isComposing && event.keyCode !== 229) {
      // A typed or picked `@成员` is the recipient (task-actions); it edits as one unit.
      const mentionNames = taskMentionNames();
      if (selectMentionForDeletion(event, mentionNames) || skipMentionWithArrow(event, mentionNames)) return;
      const list = $("#mention-list");
      const modified = event.shiftKey || event.metaKey || event.altKey || event.ctrlKey;
      if (!modified && list?.classList.contains("show") && handleMentionKey(event, list)) return;
      if (event.key === "Enter") {
        if (modified) insertComposerLineBreak(event);
        else { event.preventDefault(); if (!state.workspace?.run.task.archivedAt) event.target.form.requestSubmit(); }
        return;
      }
    }
    if (event.key !== "Escape") return;
    if (state.currentView === "workspace" && workspaceView().detailsOpen && !$("#modal-backdrop").open && !$("#mention-list")?.classList.contains("show")) { $("[data-close-task-details]")?.click();
      return; }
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
}
