import { upgradeTaskMarkdown } from "./console-content.mjs";
import { html, setHtml } from "../html.mjs";
import { stopExecutionButton } from "../communication.js";
import { laneIcon } from "../task-lanes.mjs";
// Run workspace layout, tabs, console paging and workspace loading.
import { $t } from "/client/i18n.mjs";
import { captureConsoleReading, restoreConsoleReading, followConsoleLatest, onConsoleLatest, onHistoryStart, readConsoleTail, applyConsoleRead, appendConsoleLive } from "../console-stream.mjs";
import { disposeWorkflowGraphs } from "../manual-graphs.mjs";
import { autoRetryLabel, earliestAutoRetry, providerLabel, roleExecutionStatus, workspaceAgents, workflowFocus } from "/client/console-projections.mjs";
import { state, consolePage, workspaceView, pendingHumanQuestions, session } from "./state.mjs";
import { retryableDispatches, failedRunRecovery, failedRunMessage, acceptanceReview } from "./recovery.mjs";
import { $, toast, $$, pill, roleColor, initialsOf, actionMenu } from "./components.mjs";
import { api } from "./api.mjs";
import { renderChatStream } from "./console-stream.mjs";
import { hydratePromptSnapshots } from "./console-content.mjs";
import { releaseMediaPreview, workingRefreshMarkup, rememberDirectoryReading, renderWorkingDirectory, loadWorkingDirectory, rememberDiffReading, renderWorkingChanges, loadWorkingChanges } from "./files.mjs";

/** Wire run workspace layout, tabs, console paging and workspace loading. */
export function createWorkspace({ lanes, syncActionButtons, latestExecutedAgentId, workspaceDetailsMarkup, updateWorkspaceMarkup, detailsTab, renderCollaboration, loadCollaboration, connectEvents, render }) {
  /** Paint the selected Run, preserve reading state and mount its active tab. */
  function renderWorkspace() {
    const box = $("#run-workspace");
    const restoreLaneFocus = lanes.captureFocus();
    const workspace = state.workspace?.run?.id === state.selectedRunId ? state.workspace : null;
    if (!workspace || box.dataset.runId !== workspace.run.id) releaseMediaPreview(box.querySelector("[data-media-preview]"));
    if (!workspace) {
      delete box.dataset.runId;
      lanes.dispose();
      disposeWorkflowGraphs("task");
      setHtml(box, html`${state.selectedRunId ? html`<div class="empty-state" role="status"><strong>${state.workspaceError ? $t("任务加载失败") : $t("正在加载任务…")}</strong>${state.workspaceError || $t(
        "正在读取协作记录与当前状态")}${state.workspaceError ? html`<button class="small-button" data-reload-workspace>${$t(
          "重试")}</button>` : ""}</div>` : html`<div class="empty-state"><strong>${$t("还没有选择任务")}</strong>${$t("请从任务中心进入一个任务。")}</div>`}`);
      return;
    }
    const { run, artifacts, messages, events, traces = [] } = workspace;
    const view = workspaceView(run.id);
    const pendingReplyCount = pendingHumanQuestions(workspace, view).length;
    const activeMode = view.tab === 'collaboration' ? (view.collabView === 'lanes' ? 'lanes' : 'records') : view.tab === 'console' ? 'console' : 'files';
    const focused = document.activeElement;
    const toolbarAttr = ['data-collaboration-latest', 'data-console-latest', 'data-stop-execution', 'data-refresh-directory', 'data-refresh-changes']
      .find(attr => focused?.hasAttribute(attr));
    const toolbarFocus = box.dataset.runId === run.id && focused?.closest('.workspace-toolbar') && (
      focused.getAttribute('role') === 'tab' ? `#${focused.id}` : toolbarAttr ? `[${toolbarAttr}="${CSS.escape(focused.getAttribute(toolbarAttr))}"]` : null);
    if (view.tab === "directory" || view.tab === "diff") view.fileTab = view.tab;
    view.detailsByTab ||= {};
    view.detailsOpen = view.detailsByTab[detailsTab(view)] ?? (view.tab === "collaboration" && view.collabView !== "lanes" && !window.matchMedia("(max-width: 1180px)").matches);
    const oldStream = box.querySelector("#trace-stream");
    if (box.dataset.runId === run.id) {
      rememberDirectoryReading(view);
      rememberDiffReading(view);
      for (const details of box.querySelectorAll("[data-workspace-disclosure]")) view.disclosures[details.dataset.workspaceDisclosure] = details.open;
      if (oldStream?.clientHeight) view.consoleViews.set(box.dataset.agentId, {
        ...captureConsoleReading(oldStream),
        open: [...oldStream.querySelectorAll("details[open][data-console-key]")].map((item) => item.dataset.consoleKey),
        closed: [...oldStream.querySelectorAll("details[data-default-open]:not([open])")].map((item) => item.dataset.consoleKey),
      });
    }
    const draftFocused = document.activeElement?.id === "instruction-text" && box.dataset.runId === run.id;
    const draftSelection = draftFocused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd, document.activeElement.selectionDirection] : null;
    const draftScrollTop = draftFocused ? document.activeElement.scrollTop : 0;
    const humanScroll = box.dataset.runId === run.id ? box.querySelector(".human-message-list") : null;
    const humanScrollState = humanScroll?.clientHeight ? { top: humanScroll.scrollTop, following: humanScroll.scrollHeight - humanScroll.scrollTop - humanScroll.clientHeight < 48 } : null;
    if (humanScrollState) view.collaborationScroll = humanScrollState;
    if (view.jumpLatest && view.tab === "console") view.consoleViews.delete(state.selectedAgentId);
    if (view.jumpLatest && view.tab === "collaboration") view.collaborationScroll = null;
    const focus = workflowFocus(run, traces);
    const agents = workspaceAgents(workspace, state.agents);
    const tab = view.tab;
    const sameRun = box.dataset.runId === run.id;
    const enteringConsole = tab === "console" && (!sameRun || box.dataset.fileView !== "console");
    if (!sameRun) lanes.dispose();
    else if (activeMode !== "lanes") lanes.suspend();
    const consoleAgents = tab === 'console' ? workspaceAgents(workspace, state.agents, { includeDeleted: true }) : agents;
    if (!consoleAgents.some((agent) => agent.id === state.selectedAgentId)) state.selectedAgentId = tab === 'console' ? latestExecutedAgentId(agents,traces) : null;
    const selected = consoleAgents.find((agent) => agent.id === state.selectedAgentId);
    const executions = new Map(consoleAgents.map(agent => [agent.id, roleExecutionStatus(run, traces, agent.id, workspace.dispatches)]));
    const viewedTraceId = selected && consolePage(run.id, selected.id).traceId;
    const activeTrace = executions.get(selected?.id)?.activeTrace;
    const currentFocusNode = run.currentFocus?.nodeId ? run.task.workflowSnapshot.nodes.find((node) => node.id === run.currentFocus.nodeId) : null;
    const activeStatus = ["planning", "running", "awaiting_human", "review"].includes(run.status);
    const scheduledRetries = retryableDispatches(workspace);
    const retryLabel = autoRetryLabel(earliestAutoRetry(scheduledRetries));
    const failedRecovery = failedRunRecovery(workspace);
    const failureMessage = run.status === "failed" ? failedRunMessage(workspace) : null;
    const acceptance = acceptanceReview(workspace);

    updateWorkspaceMarkup(box, html`
    <div class="workspace-summary">
      <div class="workspace-title">
        <button class="workspace-back" data-back-to-tasks aria-label="${run.task.kind === 'automation' ? $t("返回触发记录") : $t("返回任务列表")}" title="${run.task.kind === 'automation'
          ? $t("返回触发记录") : $t("返回任务列表")}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path
            d="m14 6-6 6 6 6"/></svg></button>
        <span class="workspace-crumb">${$t("任务")} /</span><h3 title="${run.task.title}">${run.task.title}</h3>
        ${run.task.kind === "automation" && run.status === "awaiting_acceptance" ? html`<span class="status-pill awaiting_acceptance">${$t("待验收")}</span>` : pill(run.status, run.status === "paused" && run.idlePatrolStopped ? $t("已挂起 · 等待新指令") : retryLabel)}
      </div>
      <div class="workspace-summary-meta">
        ${acceptance?.verified ? html`<button class="primary-button compact" data-open-completion-confirm="${run.id}">${$t("确认完成")}</button>` : ""}
        ${scheduledRetries.length ? html`<button class="small-button amber" data-retry-scheduled="${run.id}" title="${$t("立即启动等待退避的调用；失败 Trace 与原投递会保留。")}">${$t("立即重试 {0} 项调用",
          [scheduledRetries.length])}</button>` : ""}
        ${failedRecovery?.type === "orchestration" ? html`<button class="small-button amber" data-retry-orchestration="${run.id}" ${traces.some(trace=>trace.status==="running")
          ? "disabled" : ""} title="${$t("重新准备运行环境，继续原失败投递或待执行队列。")}">${$t("修复后重新尝试")}</button>` : ""}
        ${failedRecovery?.type === "node" ? html`<button class="small-button amber" data-retry-failed-node="${run.id}" ${traces.some(trace=>trace.status==="running")
          ? "disabled" : ""} data-workflow-node-id="${failedRecovery.nodeIds[0]}" title="${$t("一次恢复所有仍失败的员工，保留原会话和历史记录。")}">${$t("恢复任务")}</button>` : ""}
        ${activeStatus ? html`<button class="ghost-button" data-pause-run="${run.id}"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="5"
          width="3.2" height="14" rx="1"/><rect x="13.8" y="5" width="3.2" height="14" rx="1"/></svg>${$t("暂停")}</button>` : run.status === "paused" ? html`<button class="primary-button"
          data-resume-run="${run.id}"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path
          d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>${$t("继续执行")}</button>` : ""}
        ${actionMenu(html`${!run.task.archivedAt && !["completed",
          "cancelled"].includes(run.status) ? html`<button data-edit-task-members>${$t("编辑成员")}</button>` : ''}<button data-open-workspace-directory>${$t("打开工作目录")}</button>${activeStatus || [
          "paused", "awaiting_acceptance", "failed"].includes(run.status) ? html`<button class="danger-button" data-terminate-run="${run.id}">${$t("终止执行")}</button>` : ''}`,
            $t("更多任务操作"))}
        <button class="text-action workspace-details-toggle" data-toggle-task-details aria-expanded="${String(Boolean(view.detailsOpen))}" aria-controls="workspace-details" aria-label="${$t(
          "任务详情")}" title="${$t("任务详情（⌘I）")}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="4" width="18"
            height="16" rx="2"/><path d="M15 4v16"/></svg></button>
      </div>
    </div>
    <div class="workspace-toolbar">
      <div class="ws-tabs workspace-mode-tabs" role="tablist" aria-label="${$t("任务工作区")}">
        <button id="collaboration-mode" class="ws-tab ${activeMode === 'records' ? 'active' : ''}" data-ws-tab="collaboration" role="tab" aria-controls="collaboration-panel"
          aria-selected="${activeMode === 'records'}" tabindex="${activeMode === 'records' ? 0 : -1}" aria-keyshortcuts="1" title="${$t("记录")}" aria-label="${$t("记录")}"
          ${pendingReplyCount ? html`aria-describedby="workspace-pending-replies"` : ''}>${laneIcon('list')}${pendingReplyCount ? html`<span class="collaboration-unread"
            aria-hidden="true">${pendingReplyCount}</span><span id="workspace-pending-replies" hidden>${$t("{0} 条待你回复", [pendingReplyCount])}</span>` : ''}</button>
        <button id="lanes-mode" class="ws-tab ${activeMode === 'lanes' ? 'active' : ''}" data-ws-tab="lanes" role="tab" aria-controls="collaboration-panel"
          aria-selected="${activeMode === 'lanes'}" tabindex="${activeMode === 'lanes' ? 0 : -1}" aria-keyshortcuts="4" title="${$t("泳道")}" aria-label="${$t("泳道")}">${laneIcon('branch')}</button>
        <button id="directory-mode" class="ws-tab ${activeMode === 'files' ? 'active' : ''}" data-ws-tab="directory" role="tab" aria-controls="${view.fileTab === 'diff' ? 'working-diff-panel'
          : 'working-directory-panel'}" aria-selected="${activeMode === 'files'}" tabindex="${activeMode === 'files' ? 0 : -1}" aria-keyshortcuts="2" title="${$t("文件")}"
          aria-label="${$t("文件")}">${laneIcon('folder')}</button>
        <button id="console-mode" class="ws-tab ${activeMode === 'console' ? 'active' : ''}" data-ws-tab="console" role="tab" aria-controls="console-panel"
          aria-selected="${activeMode === 'console'}" tabindex="${activeMode === 'console' ? 0 : -1}" aria-keyshortcuts="3" title="${$t("控制台")}"
          aria-label="${$t("控制台")}">${laneIcon('terminal')}</button>
      </div>
      <div class="workspace-tools">${activeMode === 'records' ? html`<button type="button" class="collab-btn" data-collaboration-latest>${laneIcon('arrow-down')}${$t("最新")}</button>` :
        activeMode === 'files' ? workingRefreshMarkup(view) : activeMode === 'console' && selected ? html`<span data-console-execution>${stopExecutionButton(!viewedTraceId || viewedTraceId === activeTrace?.id ? activeTrace?.id : null, selected.name)}</span><button type="button" class="collab-btn"
          data-console-latest>${$t("↓ 回到最新")}</button>` : ''}</div>
    </div>
    <div class="workspace-body ${view.detailsOpen ? "details-open" : ""}">
    <div class="workspace-main">
    ${failureMessage && tab === "collaboration" ? html`<div class="workspace-failure" role="alert"><strong>${$t("本轮未完成")}</strong><span>${failureMessage}</span><small>${run.failure?.phase ===
      "workspace_baseline_missing" ? $t("历史执行、调用记录和交付文件 保留供核对；此 Run 无法安全重试。") : failedRecovery ? $t("一次恢复所有仍失败的员工，保留原会话和历史记录。") : $t("任务已归档，不能重新启动。")}</small>${run.failure?.phase ===
      "workspace_baseline_missing" ? (run.task.kind === 'automation' ? html`<button class="small-button" data-goto="automations">${$t(
        "查看自动化配置")}</button>` : html`<button class="small-button" data-action="new-task">${$t("新建任务")}</button>`) : ""}${failedRecovery ? html`<div class="workspace-failure-actions">${
          scheduledRetries.length
        ? html`<button class="small-button amber" data-retry-scheduled="${run.id}">${$t("重试")}</button>` : ""}${failedRecovery.type === "orchestration"
        ? html`<button class="small-button amber" data-retry-orchestration="${run.id}" ${traces.some(trace=>trace.status==="running")
        ? "disabled" : ""}>${$t("修复后重新尝试")}</button>` : ""}${failedRecovery.type === "node" ? html`<button class="small-button amber" data-retry-failed-node="${run.id}" ${traces.some(trace=>
        trace.status==="running") ? "disabled" : ""} data-workflow-node-id="${failedRecovery.nodeIds[0]}">${$t("恢复任务")}</button>` : ""}<button class="small-button" data-ws-tab="console">${$t(
          "查看控制台日志")}</button></div>` : ""}</div>` : ""}
    <div class="workspace-grid" id="console-panel" role="tabpanel" aria-labelledby="console-mode" ${tab !== "console" ? "hidden" : ""}>
      <nav class="role-nav" aria-label="${$t("角色与执行")}">
        <div class="console-members-heading">${$t("成员")} <span>${agents.length}</span></div><div class="role-list">
          ${agents.map((agent) => {
              const execution = executions.get(agent.id);
              return html`<button class="role-card ${agent.id === selected?.id ? "selected" : ""}" data-execution-state="${execution.state}" data-select-agent="${agent.id}" aria-pressed="${String(
              agent.id === selected?.id)}" aria-label="${$t("查看 {0} 的控制台，{1}", [agent.name, execution.label])}">
              <span class="role-avatar ${roleColor(agent)}">${initialsOf(agent)}</span>
              <span><strong title="${agent.name}">${agent.name}</strong><small><span>${providerLabel(agent)} ·</span> <span>${execution.label}</span></small></span>
              <span class="role-console-affordance">${execution.active ? html`<span class="member-running-dot" aria-label="${$t("正在执行")}"></span>` : ""}<svg width="16" height="16"
              viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg></span>
            </button>`;
            })}
        </div>
      </nav>
      <div class="console-main">
        ${selected ? html`<div class="console-heading"><div><strong>${selected.name}</strong><span>${$t("{0}{1} · {2} 次执行", [providerLabel(selected),
          selected.runtime?.model ? ` · ${selected.runtime.model}` : "", traces.filter((trace) =>
            trace.agentId === selected.id).length])}</span></div></div>
        ` : html`<div class="chat-empty">${$t("请选择一位员工查看控制台。")}</div>`}
        <div id="tab-console">
          <div class="chat-stream" id="trace-stream" aria-live="polite" tabindex="0" aria-label="${$t("控制台")}"></div>
        </div>
      </div>
    </div>
    <section id="working-directory-panel" class="working-directory-panel" role="tabpanel" aria-labelledby="directory-mode" ${tab !== "directory" ? "hidden" : ""}></section>
    <section id="working-diff-panel" class="working-diff-panel" role="tabpanel" aria-labelledby="directory-mode" ${tab !== "diff" ? "hidden" : ""}></section>
    <section class="collaboration-panel" id="collaboration-panel" role="tabpanel" aria-labelledby="${activeMode === 'lanes' ? 'lanes-mode' : 'collaboration-mode'}" ${tab !== "collaboration" ? "hidden" : ""}></section>
    </div>
    ${view.detailsOpen ? html`<button class="workspace-details-backdrop" data-close-task-details aria-label="${$t("关闭任务详情")}"></button>${workspaceDetailsMarkup(workspace, { agents, currentFocusNode,
      view })}` : ""}
    </div>`, sameRun, box.dataset.agentId === (selected?.id || ""));
    if (view.detailsOpen) void upgradeTaskMarkdown(box.querySelector("#task-description-content"), run);
    const enteringDirectory = tab === 'directory' && (box.dataset.fileView !== 'directory' || box.dataset.runId !== run.id);
    const enteringChanges = tab === 'diff' && (box.dataset.fileView !== 'diff' || box.dataset.runId !== run.id);
    box.dataset.fileView = tab;
    box.dataset.runId = run.id;
    box.dataset.agentId = selected?.id || "";

    if (tab === "console") renderConsolePage();
    if (tab === "directory") renderWorkingDirectory(run.id, enteringDirectory);
    if (tab === "diff") { renderWorkingChanges(run.id, enteringChanges); if (enteringChanges || (!view.changes && !view.changesLoading && !view.changesError)) void loadWorkingChanges(run.id); }
    if (tab === "collaboration") renderCollaboration(workspace, agents, { readingCaptured: true });
    if (view.pendingRunAction || view.stoppingTraces?.size) syncActionButtons(view);
    restoreLaneFocus?.();
    if (toolbarFocus && document.activeElement === document.body) {
      box.querySelector(`.workspace-toolbar ${toolbarFocus}`)?.focus({ preventScroll: true });
    }
    const stream = $("#trace-stream");
    const consoleView = view.consoleViews.get(selected?.id);
    if (tab === "console" && consoleView) {
      for (const details of stream.querySelectorAll("details[data-console-key]")) details.open = consoleView.open.includes(details.dataset.consoleKey) || (details.dataset.defaultOpen !== undefined
        && !(consoleView.closed || []).includes(details.dataset.consoleKey));
      restoreConsoleReading(stream, consoleView);
    }
    const followConsole = !consoleView || consoleView.following || view.jumpLatest;
    view.jumpLatest = false;
    requestAnimationFrame(() => {
      if (stream.isConnected && tab === "console" && followConsole && captureConsoleReading(stream).following) followConsoleLatest(stream);
    });
    if (draftFocused && $("#instruction-text")) {
      $("#instruction-text").focus({ preventScroll: true });
      $("#instruction-text").setSelectionRange(...draftSelection);
      $("#instruction-text").scrollTop = draftScrollTop;
    }
    disposeWorkflowGraphs("task");
    if (tab === "directory" && (enteringDirectory || (!view.directory && !view.directoryLoading && !view.directoryError))) loadWorkingDirectory(run.id);
    if (tab === "console" && selected) { const page = consolePage(run.id, selected.id); if (!page.loading && (enteringConsole || (!page.loaded && !page.error))) loadConsolePage(run.id, selected.id); }
  }

  /** Display the selected employee's loaded console window. */
  function renderConsolePage({ prepend = false } = {}) {
    if (state.currentView !== "workspace" || workspaceView().tab !== "console") return;
    const stream = $("#trace-stream"), agent = workspaceAgents(state.workspace, state.agents, { includeDeleted: true }).find((item) => item.id === state.selectedAgentId);
    if (!stream || !agent) return;
    const page = consolePage(state.selectedRunId, agent.id);
    const { activeTrace } = roleExecutionStatus(state.workspace.run, state.workspace.traces, agent.id, state.workspace.dispatches);
    const execution = $('#run-workspace [data-console-execution]');
    const stop = !page.traceId || page.traceId === activeTrace?.id ? activeTrace?.id : null;
    if (execution && (execution.firstElementChild?.dataset.stopExecution ?? null) !== (stop ?? null)) {
      const hadFocus = execution.contains(document.activeElement);
      setHtml(execution, stopExecutionButton(stop, agent.name));
      if (hadFocus) $('#run-workspace [data-console-latest]')?.focus({ preventScroll: true });
    }
    if (stream.dataset.readingAgent !== agent.id) { followConsoleLatest(stream); stream.dataset.readingAgent = agent.id; }
    onConsoleLatest(stream, () => { if (page.browsingHistory) void loadConsolePage(state.selectedRunId, agent.id, { reset: true, traceId: page.traceId }); });
    const reading = captureConsoleReading(stream);
    const open = new Set([...stream.querySelectorAll("details[open][data-console-key]")].map((item) => item.dataset.consoleKey));
    const closed = new Set([...stream.querySelectorAll("details[data-default-open]:not([open])")].map((item) => item.dataset.consoleKey));
    const traces = page.loaded ? [...new Map([...(page.traces || []), ...state.workspace.traces].map(trace => [trace.id, trace])).values()] : [];
    renderChatStream(page.events, agent, { traceId: page.traceId, hasMore: page.hasMore, boundary: page.windowStart, historical: Boolean(page.liveEvents), traces, showEmpty: page.loaded
      && !page.hasMore && !page.error });
    const controls = document.createElement("div"); controls.className = "console-history-controls";
    setHtml(controls, html`${page.traceId ? html`<button class="small-button" data-console-reset>${$t("查看该角色全部执行")}</button>` : ""}${page.loading && !page.silent
      ? html`<span role="status">${$t("正在加载记录…")}</span>` : ""}${page.error ? html`<span role="alert">${page.error}</span><button class="small-button" data-console-retry>${$t("重试")}</button>` : ""}`);
    for (const button of controls.querySelectorAll("button")) button.disabled = page.loading && !page.silent;
    const oldControls = stream.querySelector(".console-history-controls");
    if (!oldControls) stream.prepend(controls);
    else if (oldControls.outerHTML !== controls.outerHTML) oldControls.replaceWith(controls);
    for (const details of stream.querySelectorAll("details[data-console-key]")) details.open = open.has(details.dataset.consoleKey) || (details.dataset.defaultOpen !== undefined
      && !closed.has(details.dataset.consoleKey));
    restoreConsoleReading(stream, reading, { prepend, latest: page.forceLatest });
    page.forceLatest = false;
    onHistoryStart(stream, page.hasMore && !page.error ? page.nextBefore : null,
      () => loadConsolePage(state.selectedRunId, agent.id, { older:true }));
  }

  /** Open the employee console at the Trace associated with the message. */
  async function openCollaborationTurn(traceId, startMessageId) {
    const runId = state.selectedRunId;
    const trace = state.workspace.traces.find(item => item.id === traceId) || (await api(`/api/runs/${runId}/traces/${traceId}`)).trace;
    if(trace&&!state.workspace.traces.some(item=>item.id===trace.id))state.workspace.traces.push(trace);
    if (!trace) return toast($t("来源 Trace 在当前 Run 中不可读取。"), true);
    state.selectedAgentId = trace.agentId;
    workspaceView().jumpLatest = false; workspaceView().tab = "console";
    renderWorkspace();
    await loadConsolePage(runId, trace.agentId, { reset: true, traceId });
    if (state.currentView !== "workspace" || state.selectedRunId !== runId || state.selectedAgentId !== trace.agentId || workspaceView(runId).tab !== "console" || consolePage(runId,
      trace.agentId).traceId !== traceId) return;
    const key = startMessageId || trace.inputMessageId || trace.id;
    const prompt = document.querySelector(`[data-turn-message-id="${CSS.escape(key)}"]`);
    if (!prompt) return toast($t("本轮提示词定位失败，请重试。"), true);
    prompt.open = true;
    if (prompt.closest(".console-execution")) prompt.closest(".console-execution").open = true;
    consolePage(runId, trace.agentId).browsingHistory = true;
    await hydratePromptSnapshots([...prompt.querySelectorAll("[data-prompt-snapshot]")]);
    prompt.scrollIntoView({ block: "start" });
    // A deliberate jump to history stops following the tail. Otherwise a prompt
    // near the end still reads as "latest" and later body growth pulls it away.
    const stream = prompt.closest("#trace-stream");
    if (stream) restoreConsoleReading(stream, { ...captureConsoleReading(stream), following: false });
    prompt.querySelector("summary")?.focus({ preventScroll: true });
  }

  /** Merge history or a refreshed tail into the current employee console. */
  async function loadConsolePage(runId, agentId, { older = false, reset = false, traceId } = {}) {
    if(state.currentView!=='workspace' || state.selectedRunId!==runId || workspaceView(runId).tab!=='console')return;
    const page = consolePage(runId, agentId);
    if (page.loading && !reset && !(older && page.silent)) return;
    if (older && (!page.hasMore || !page.nextBefore)) return;
    if (traceId !== undefined && traceId !== page.traceId) {
      Object.assign(page, { traceId, events: [], traces: [], loaded: false, browsingHistory: false, liveEvents: null, headId: null, hasMore: false, nextBefore: null });
    }
    const request = ++page.request;
    const arriving = new Map(); page.loadingEvents = arriving;
    const query = new URLSearchParams({ agentId, limit: "50" });
    if (page.traceId) query.set("traceId", page.traceId);
    page.silent = page.loaded && !older && !reset;
    page.loadingMode = reset ? 'reset' : older ? 'older' : 'tail';
    page.loading = true; page.error = null;
    if (state.selectedRunId === runId && state.selectedAgentId === agentId) renderConsolePage();
    try {
      const fetchPage = (before, limit) => { const params = new URLSearchParams(query); params.set("limit", String(limit)); if (before) params.set('before', before);
        return api(`/api/runs/${encodeURIComponent(runId)}/console?${params}`); };
      const isCurrent = () => request === page.request && state.currentView === 'workspace' && state.selectedRunId === runId && workspaceView(runId).tab === 'console'
        && state.selectedAgentId === agentId;
      const result = await readConsoleTail(older || reset ? [] : page.liveEvents || page.events, fetchPage, {
        headId: !older && !reset ? page.headId : null, before: older ? page.nextBefore : undefined, isCurrent
      });
      if (!result || !isCurrent()) return;
      const stream = $("#trace-stream");
      const holdReading = stream && !captureConsoleReading(stream).following;
      applyConsoleRead(page, result, { older, latest: reset, arriving: [...arriving.values()], holdReading });
      page.forceLatest = reset && !page.traceId;
      page.retryOptions = null;
    } catch (error) {
      if (request === page.request) {
        if (reset) appendConsoleLive(page, [...arriving.values()], true);
        page.error = error.message; page.retryOptions = { older, reset, traceId };
      }
    } finally {
      if (request === page.request) {
        page.loading = false; page.loadingMode = null; page.loadingEvents = null;
        if (state.selectedRunId === runId && state.selectedAgentId === agentId) renderConsolePage({ prepend: older && !page.error });
      }
    }
  }

  /** Load the active Run summary and refresh its selected tab. */
  async function loadWorkspace(runId = state.selectedRunId, { quiet = false } = {}) {
    if (!runId) { renderWorkspace(); return; }
    const request = ++session.workspaceRequest;
    state.selectedRunId = runId;
    state.workspaceError = null;
    if (state.currentView === "workspace" && state.workspace?.run.id !== runId) renderWorkspace();
    connectEvents(runId);
    try {
      const workspace = await api(`/api/runs/${runId}/workspace?view=compact`);
      if (request !== session.workspaceRequest || state.selectedRunId !== runId || state.currentView !== "workspace") return;
      state.workspace = workspace;
      if(workspace.run.task.kind === "automation") state.automationId=workspace.run.task.automationId;
      $$(".nav-item").forEach(item=>item.classList.toggle("active", item.dataset.view === (workspace.run.task.kind === "automation" ? "automations" : "tasks")));
      const task = state.tasks.find((item) => item.id === workspace.run.taskId);
      if (task) { task.status = workspace.run.task.status; task.archivedAt = workspace.run.task.archivedAt; task.deletionBlockedBy = workspace.run.task.deletionBlockedBy;
        task.updatedAt = workspace.run.task.updatedAt; }
      const run = state.runs.find((item) => item.id === runId);
      if (run) { run.status = workspace.run.status; run.traceCount = workspace.run.traceCount;
        }
      if (state.currentView === "workspace" && location.pathname !== `/runs/${encodeURIComponent(runId)}`) history.replaceState({}, "", `/runs/${encodeURIComponent(runId)}`);
      render();
      if(workspaceView(runId).tab==='collaboration') {
        if (workspaceView(runId).collabView==='lanes') void lanes.refresh();
        else void loadCollaboration(runId);
      }
    } catch (error) {
      if (request !== session.workspaceRequest || state.selectedRunId !== runId || state.currentView !== 'workspace') return;
      state.workspaceError = error.message;
      if (!state.workspace || state.workspace.run.id !== runId) renderWorkspace();
      if (!quiet) toast(error.message, true);
    }
  }

  return { renderWorkspace, renderConsolePage, openCollaborationTurn, loadConsolePage, loadWorkspace };
}
