// Route selection, directory state and per-Run reading positions.

/** Decode the initial view and its optional deep-link selection. */
function routeFromLocation() {
  const automation = location.pathname.match(/^\/automations(?:\/([^/]+))?$/);
  if (automation) return { view: "automations", automationId: automation[1] || null, runId: null };
  const settings = location.pathname.match(/^\/settings(?:\/(general|appearance|workspaces|workspace|cli|runtime|devices|updates|logs|notifications))?$/);
  if (settings || location.pathname.startsWith("/settings/")) return { view: "settings", runId: null, settingsPage: settings?.[1] || "general" };
  const chat = location.pathname.match(/^\/communication(?:\/([^/]+))?$/);
  if (chat) return { view: "communication", runId: null, chatId: chat[1] || null };
  const match = location.pathname.match(/^\/runs\/([^/]+)$/);
  if (match) return { view: "workspace", runId: decodeURIComponent(match[1]) };
  const manualMatch = location.pathname.match(/^\/manual\/(data-model|system-architecture|task-flow)$/);
  if (manualMatch) return { view: "manual", runId: null, manualPage: manualMatch[1] };
  if (location.pathname === "/tasks/archive") return { view: "tasks", runId: null, taskArchiveView: true };
  const view = location.pathname.replace(/^\//, "") || location.hash.slice(1) || "tasks";
  return { view: ["inbox", "overview", "tasks", "teams", "workflows", "agents", "roles", "manual", "marketplace", "mcp-marketplace"].includes(view) ? view : "tasks", runId: null,
    manualPage: "data-model" };
}
const initialRoute = routeFromLocation();
// Keep transient requests, timers and modal callbacks outside server bootstrap data.
const session = {
  dataVersion: 0, taskVersion: 0, chatVersion: 0, automationVersion: 0,
  workspaceRequest: 0, refreshRequest: 0, directoryRequest: 0,
  workspaceRefreshTimer: undefined, consoleRenderTimer: undefined, directoryTimer: undefined,
  searchShortcuts: globalThis.window?.batonDesktop?.searchShortcuts?.current,
  resetRequestActive: false, modalCancel: null, presentationPreferences: undefined,
};

const state = {
  automationId: initialRoute.automationId || null,
  agents: [], teams: [], tasks: [], runs: [], events: [], workflowTemplates: [], roles: [],
  workspace: null, selectedRunId: initialRoute.runId, selectedAgentId: null,
  taskChip: initialRoute.taskArchiveView ? "archived" : "all",
  taskSearch: { name: "", status: initialRoute.taskArchiveView ? "archived" : "all", workflow: "all" }, taskArchiveView: Boolean(initialRoute.taskArchiveView),
  currentView: initialRoute.view, manualPage: initialRoute.manualPage || "data-model",
  settingsPage: initialRoute.settingsPage || "general",
  selectedChatId: initialRoute.chatId || null,
  eventSource: null, listPages: { tasks: 1, archive: 1, teams: 1, workflows: 1, agents: 1, roles: 1 },
};
// Local interaction state is scoped to a Run; it never changes domain state.
const workspaceViews = new Map();
// Retain only three Runs' expensive pages. Keep lightweight reader state,
// drafts, uploads and unconfirmed outgoing messages independently.
const recentWorkspaces = new Set();
function retainWorkspace(runId) {
  recentWorkspaces.delete(runId);
  recentWorkspaces.add(runId);
  if (recentWorkspaces.size <= 3) return;
  const oldest = recentWorkspaces.values().next().value;
  recentWorkspaces.delete(oldest);
  const view = workspaceViews.get(oldest);
  ++view.directoryRequest; ++view.fileRequest; ++view.changesRequest; ++view.diffRequest;
  view.collaborationRequest = (view.collaborationRequest || 0) + 1;
  Object.assign(view, {
    snapshot: null, collaborationItems: null, collaborationLoaded: false, collaborationHasMore: false, collaborationBefore: null,
    collaborationPending: null, collaborationLoading: false, collaborationError: null, collaborationRetryOlder: false,
    collaborationScroll: null, collaborationPrependReading: null, collaborationRefreshQueued: false,
    directory: null, directoryPages: null, filePreview: null, directoryLoading: false, pendingMediaPreview: null,
    changes: null, changesLoading: false, diffPreview: null, diffTreeSource: null, diffDirectories: null,
  });
  for (const key of consolePages.keys()) if (key.startsWith(oldest + ":")) consolePages.delete(key);
}
const consolePages = new Map();

/** Keep independent paging state for each Run and employee. */
function consolePage(runId, agentId) {
  const key = `${runId}:${agentId}`;
  if (!consolePages.has(key)) consolePages.set(key, { events: [], loaded: false, loading: false, hasMore: false, nextBefore: null, request: 0, traceId: null });
  return consolePages.get(key);
}
/** Reuse the reader state and drafts when revisiting a Run. */
function workspaceView(runId = state.selectedRunId) {
  if (!workspaceViews.has(runId)) workspaceViews.set(runId, { draft: "", disclosures: {}, consoleOpen: false, consoleViews: new Map(), collaborationScroll: null, directory: null, directoryRequest: 0, fileRequest: 0,
    selectedPath: null, filePreview: null, directoryOpen: Object.create(null), directoryScroll: Object.create(null), changes: null, changesLoading: false, changesRequest: 0, diffRequest: 0,
    selectedDiffPath: null, diffPreview: null, diffScroll: Object.create(null), tab: "collaboration" });
  if (runId && runId === state.selectedRunId && state.currentView === "workspace") retainWorkspace(runId);
  return workspaceViews.get(runId);
}

/** A saved human reply can arrive before the corresponding workspace snapshot. */
function pendingHumanQuestions(workspace, view) {
  return (workspace.pendingQuestions || []).filter(question => question.recipient.type === "human" && !view.answeredQuestions?.has(question.id));
}

const runOfTask = (taskId) => state.runs.find((run) => run.taskId === taskId || run.task?.id === taskId);

export { routeFromLocation, state, consolePages, consolePage, workspaceView, pendingHumanQuestions, runOfTask, session };

/** A resize can temporarily fit the entire history. Retain its previous anchor in that case. */
export function rememberCollaboration(view, list) {
  if (!list?.clientHeight || list.scrollHeight <= list.clientHeight) return;
  view.collaborationScroll = {
    top: list.scrollTop,
    following: list.scrollTop > 0 && list.scrollHeight - list.scrollTop - list.clientHeight < 48,
  };
}
