// SSE subscriptions, reconnects and coalesced visible-page refreshes.
import { $t } from "/client/i18n.mjs";
import { captureConsoleReading, appendConsoleLive } from "../console-stream.mjs";
import { retainsConsoleEvent } from "/client/console-projections.mjs";
import { state, consolePages, workspaceView, session } from "./state.mjs";
import { $ } from "./components.mjs";
import { loadWorkingChanges } from "./files.mjs";
import { renderTasks } from "./tasks.mjs";

/** Wire sSE subscriptions, reconnects and coalesced visible-page refreshes. */
export function createLiveEvents({ refreshDirectory, communicationUI, refreshNavigation, renderConsolePage, loadConsolePage, loadWorkspace, automationUI }) {
  /** Reflect the event connection state in the sidebar. */
  function setLiveIndicator(connected) {
    const indicator = $("#live-indicator");
    indicator.classList.toggle("off", !connected);
    const label = connected ? $t("实时同步") : $t("已断开");
    indicator.querySelector(".live-label").textContent = label;
    indicator.setAttribute("aria-label", $t("实时同步：{0}", [connected ? $t("已连接") : $t("已断开")]));
    indicator.title = indicator.getAttribute("aria-label");
  }
  let taskListRefreshPending = false;
  let taskListRefreshDirty = false;
  /** Coalesce task-list updates that arrive during a directory request. */
  async function refreshLiveTaskList() {
    taskListRefreshDirty = true;
    if (taskListRefreshPending) return;
    taskListRefreshPending = true;
    try {
      while (taskListRefreshDirty && state.currentView === 'tasks') {
        taskListRefreshDirty = false;
        await refreshDirectory();
        if (state.currentView === 'tasks') renderTasks();
      }
    } catch { /* A subsequent change or foreground refresh retries the read. */ }
    finally { taskListRefreshPending = false; }
  }
  /** Forward changed topics to the currently visible page. */
  function refreshWorkspaceTopics(topics) {
    if (topics.includes('tasks')) session.taskVersion++;
    if (topics.includes('chats')) session.chatVersion++;
    if (topics.includes('automations')) session.automationVersion++;
    if (document.visibilityState === 'hidden' || session.resetRequestActive) return;
    const tasks = topics.includes('tasks');
    const chats = topics.includes('chats');
    if (tasks || chats) void refreshNavigation();
    if (state.currentView === 'tasks' && tasks) void refreshLiveTaskList();
    if (state.currentView === 'workspace' && tasks) scheduleWorkspaceRefresh(state.selectedRunId);
    if (state.currentView === 'automations' && (tasks || topics.includes('automations'))) void automationUI.refreshQuietly();
    if (state.currentView === 'communication' && (chats || topics.includes('chat-console'))) communicationUI.refreshLive();
  }
  /** Subscribe to workspace and Run events for the selected route. */
  function connectEvents(runId) {
    if (state.eventSource?.runId === runId) return;
    state.eventSource?.close();
    clearTimeout(session.workspaceRefreshTimer); session.workspaceRefreshTimer = null;
    clearTimeout(session.consoleRenderTimer); session.consoleRenderTimer = null;
    for (const [key, page] of consolePages) if (key.startsWith(`${runId}:`)) { page.request++; page.loading = false; page.loaded = false; page.events = []; page.error = null; page.hasMore = false;
      page.nextBefore = null; page.headId = null; page.liveEvents = null; page.browsingHistory = false; page.traces = []; page.retryOptions = null; }
    for(const key of consolePages.keys())if(!key.startsWith(`${runId}:`))consolePages.delete(key);
    const source = new EventSource('/api/workspace/events' + (runId ? '?runId=' + encodeURIComponent(runId) : ''));
    source.addEventListener("auth-expired", async () => {
      // A stream opened before token rotation can end while the latest cookies still work.
      // EventSource reconnects on EOF with the current cookies.
      const session = await fetch("/api/auth/session", {cache:"no-store"}).catch(() => null);
      if (state.eventSource === source && session?.status === 401) {
        source.close();
        location.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
      }
    });
    source.addEventListener("workspace-change", message => {
      if (state.eventSource === source) refreshWorkspaceTopics(JSON.parse(message.data));
    });
    source.runId = runId;
    let connected = false;
    source.addEventListener("open", () => {
      if (state.eventSource !== source) return;
      setLiveIndicator(true);
      refreshWorkspaceTopics(['tasks', 'chats', 'chat-console', 'automations']);
      if (connected && runId) {
        if (workspaceView(runId).consoleOpen && state.selectedAgentId) loadConsolePage(runId, state.selectedAgentId);
      }
      connected = true;
    });
    source.addEventListener("error", () => { if (state.eventSource === source) setLiveIndicator(false); });
    let changesTimer;
    const refreshChanges = () => {
      if (changesTimer || workspaceView(runId).tab !== 'diff') return;
      changesTimer = setTimeout(() => {
        changesTimer = null;
        if (state.eventSource !== source || state.currentView !== 'workspace' || state.selectedRunId !== runId || workspaceView(runId).tab !== 'diff') return;
        if (workspaceView(runId).changesLoading) refreshChanges();
        else void loadWorkingChanges(runId);
      }, 700);
    };
    source.addEventListener("run-event", (message) => {
      if (state.eventSource !== source || state.currentView !== "workspace" || state.selectedRunId !== runId) return;
      const event = JSON.parse(message.data);
      if (event.type.startsWith('artifact.') || ['trace.completed','trace.failed'].includes(event.type) || event.data?.presentation === 'tool_result') refreshChanges();
      const page = consolePages.get(`${runId}:${event.actor?.id}`);
      if (page && retainsConsoleEvent(event) && (page.loaded || page.loading) && (!page.traceId || page.traceId === event.data?.traceId) && !page.events.some((item) => item.id === event.id)) {
        if (page.loadingEvents) { page.loadingEvents.set(event.id, event); if (page.loadingEvents.size > 201) page.loadingEvents.delete(page.loadingEvents.keys().next().value); }
        // A latest-page replacement buffers concurrent SSE until its response;
        // never attach a new tail to a stale historical window across a gap.
        if (page.loadingMode !== 'reset') {
          const stream = event.actor.id === state.selectedAgentId && workspaceView(runId).consoleOpen && $("#trace-stream");
          const holdReading = page.loadingMode === 'older' || (page.events.length >= 200 && stream && !captureConsoleReading(stream).following);
          appendConsoleLive(page, [event], holdReading);
          if (event.actor?.id === state.selectedAgentId && workspaceView(runId).consoleOpen && !session.consoleRenderTimer) session.consoleRenderTimer = setTimeout(() => {
            session.consoleRenderTimer = null; renderConsolePage(); }, 100);
        }
      }
      if (event.type !== "runtime.event" || event.data?.subtype === "init") scheduleWorkspaceRefresh(runId);
    });
    state.eventSource = source;
  }
  /** Coalesce Run changes into a single delayed workspace refresh. */
  function scheduleWorkspaceRefresh(runId) {
    if (session.workspaceRefreshPending === state.eventSource && state.eventSource) {
      session.workspaceRefreshQueued = true;
      return;
    }
    if (session.workspaceRefreshTimer) return;
    session.workspaceRefreshTimer = setTimeout(async () => {
      session.workspaceRefreshTimer = null;
      if (state.currentView !== "workspace" || state.selectedRunId !== runId) return;
      const source = state.eventSource;
      session.workspaceRefreshPending = source;
      session.workspaceRefreshQueued = false;
      try { await loadWorkspace(runId, { quiet: true }); }
      finally {
        if (session.workspaceRefreshPending === source) {
          session.workspaceRefreshPending = null;
          if (session.workspaceRefreshQueued && state.eventSource === source) scheduleWorkspaceRefresh(runId);
        }
      }
    }, 500);
  }

  return { refreshWorkspaceTopics, connectEvents };
}
