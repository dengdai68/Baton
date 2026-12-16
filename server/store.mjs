import { missionCommands } from "./store/missions.mjs";
import { RUNTIME_IDS } from "../client/runtime-providers.mjs";
import { automationCommands } from "./automations.mjs";
import { communicationCommands, runtimeConnectionKey, sessionHandover } from "./communication-store.mjs";
import { historyCommands } from "./history/index.mjs";
import { createSqlitePersistence } from "./persistence.mjs";
import { pendingProviderRetry } from "./provider-retry.mjs";
import { createStateJournal } from "./state-journal.mjs";
import { createCatalogContext } from "./store/catalog-context.mjs";
import { employeeCommands, roleCommands, settingsCommands, teamCommands, workflowCommands } from "./store/catalog.mjs";
import { collaborationCommands, messageCommands } from "./store/collaboration.mjs";
import { dispatchCommands } from "./store/dispatch.mjs";
import { extensionCommands } from "./store/extensions.mjs";
import { initialWorkspaceState, restoreLegacyRuns } from "./store/initial-state.mjs";
import { memberSessionCommands } from "./store/member-sessions.mjs";
import { consoleQueries, directoryLists, directoryQueries } from "./store/queries.mjs";
import { runWorkspaceCommands } from "./store/run-workspace.mjs";
import { runCommands } from "./store/runs.mjs";
import { canonicalJson, clone, id, now, text } from "./store/shared.mjs";
import { acceptanceCommands, taskCommands, taskDeletionCommands } from "./store/tasks.mjs";
import { traceCommands } from "./store/traces.mjs";
import { workspaceAccessCommands } from "./store/workspace-access.mjs";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

// Clear execution history using a dedicated persistence handle.
export function clearWorkspaceHistory(databasePath, configurationDirectory) {
  const persistence = createSqlitePersistence(databasePath, { configurationDirectory });
  try {
    persistence.clearExecutionCollections([
      "tasks",
      "runs",
      "traces",
      "artifacts",
      "messages",
      "decisions",
      "dispatches",
      "runAttachments",
      "automationTriggers",
      "communicationConversations",
      "communicationDeliveries",
      "communicationMessages",
      "communicationEvents",
      "communicationAttachments",
      "consultationThreads",
    ]);
  } finally {
    persistence.close();
  }
}

// Assemble the Store around a single journal, transaction and notification boundary.
export function createStore(
  {
    databasePath = process.env.BATON_DB_PATH || ":memory:",
    workspaceRoot = null,
    workspaceRootAuthoritative = false,
    onSaveDiagnostic,
    onLoadDiagnostic,
    onAttentionWaitStart,
    configurationDirectory,
    configurationPublish,
    runtimeInstalled = () => true,
  } = {},
) {
  if (workspaceRoot !== null && (!isAbsolute(workspaceRoot) || resolve(workspaceRoot) === "/")) {
    throw new Error("系统工作根目录必须是非根绝对目录");
  }
  const persistence = createSqlitePersistence(databasePath, {
    onSaveDiagnostic,
    onLoadDiagnostic,
    configurationDirectory,
    configurationPublish,
  });
  const loaded = persistence.load({ lazy: true });
  const initialState = initialWorkspaceState(loaded, persistence);
  const journal = createStateJournal(initialState), state = journal.state;
  state.roles ||= [];
  // Current configuration uses ordered roleIds. Immutable historical snapshots
  // retain their own singular/plural shape and are never resolved against live roles.
  if (state.agents.some((employee) => employee.roleId)) {
    persistence.close();
    throw new Error(
      "旧员工 roleId 配置已废弃；请在旧版本解除角色绑定后升级，或显式重新初始化配置。不会自动迁移或清除数据。",
    );
  }
  state.runAttachments ||= [];
  state.dispatches ||= [];
  state.extensionRemovals ||= [];
  state.extensionCatalog ||= [];
  state.settings ||= {};
  state.settings.installationId ||= randomUUID();
  // Provider slots are permanent; IDs remain stable for employee references.
  state.settings.runtimeProfiles ||= [];
  const catalog = createCatalogContext(state, journal, runtimeInstalled);
  const { getAgent, employeeConfiguration, effectiveRuntime, withRoleSnapshot, profiles, ensureProfile, bindRuntime } =
    catalog;
  for (const provider of RUNTIME_IDS) {
    if (profiles().filter((item) => item.provider === provider).length > 1) {
      throw new Error(`Runtime ${provider} 存在多项旧配置，请先合并为每种 Provider 一项；不会自动迁移或重置数据`);
    }
    ensureProfile({ provider });
  }
  for (const employee of state.agents.filter((item) => item.status !== "deleted")) {
    employee.runtime = bindRuntime(employee.runtime);
  }
  for (const employee of state.agents) {
    employee.kind ||= employee.system ? "manager" : "business";
    employee.systemPrompt ??= employee.description || "";
    employee.roleIds ??= [];
    delete employee.roleId;
    delete employee.role;
  }
  restoreLegacyRuns(loaded, state, journal, withRoleSnapshot);
  persistence.save(state, loaded?.settings?.installationId ? journal : null);
  journal.commit();
  if (!loaded?.settings?.installationId) Object.assign(initialState, persistence.load({ lazy: true }));
  let transactionDepth = 0;
  const pendingEvents = [], pendingNotifications = [];
  // Remember the exact transition even if a pause and resume occur between two reminder checks.
  const waitStarts = new Map();
  // Delivery observers run after the outer transaction commits.
  function deliverWaitStart(wait) {
    try {
      onAttentionWaitStart?.(wait);
    } catch { /* Notification state cannot change a committed Run. */ }
  }
  // Publish the start of a wait after the transaction that entered it.
  function beginWait(runId, status, since) {
    const wait = { runId, status, since: Date.parse(since) };
    if (transactionDepth) waitStarts.set(runId, wait);
    else deliverWaitStart(wait);
  }
  const notificationListeners = new Set();
  const deliverNotification = (notice) => {
    for (const listener of notificationListeners) {
      try {
        listener(clone(notice));
      } catch { /* Presentation cannot roll back business state. */ }
    }
  };
  const notify = (notice) => {
    if (transactionDepth) pendingNotifications.push(notice);
    else deliverNotification(notice);
  };
  const listeners = new Set();
  // A standalone write commits immediately. A nested write joins the outer transaction.
  const save = () => {
    if (!transactionDepth) {
      persistence.save(state, journal);
      journal.commit();
    }
  };
  const getTeam = (value) => journal.get("teams", value);
  const getTask = (value) => journal.get("tasks", value);
  const getRun = (value) => journal.get("runs", value);
  const getTrace = (value) => journal.get("traces", value);
  const getRole = (value) => journal.get("roles", value);
  const taskRuns = (taskId) =>
    journal.select("runs", "taskId", taskId).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt) ||
      (journal.entry("runs", b.id).position - journal.entry("runs", a.id).position)
    );
  const runAgent = (current, agentId) =>
    current?.participants?.find((item) =>
      item.type === "agent" && item.id === agentId && !(current.removedParticipantIds || []).includes(item.id)
    ) || (current?.manager?.id === agentId ? current.manager : null);
  // Task membership stays frozen. From the next turn the
  // Runtime follows the employee once its selected connection differs from the one
  // frozen into the task; an unchanged employee keeps the frozen (or task-level)
  // Runtime. The comparison uses the user-selected connection identity
  // (provider/model/profile/effort and extension selection), not the executable
  // path: the executable is resolved from the shared profile at load time and is
  // not part of what the user picked. Deleted employees and an invalid live
  // configuration keep the frozen value.
  const connectionIdentity = (value) =>
    canonicalJson({
      provider: value?.provider || "claude-code",
      model: value?.model || "",
      profile: value?.profile || "",
      effort: value?.effort || "",
      extensionSelection: value?.extensionSelection || null,
    });
  const followedRuntime = (employeeId, frozenRuntime, runRuntime = frozenRuntime) => {
    const employee = getAgent(employeeId);
    if (!employee || employee.status === "deleted") return runRuntime;
    let live;
    try {
      live = effectiveRuntime(employee);
    } catch {
      return runRuntime;
    }
    return connectionIdentity(live) === connectionIdentity(frozenRuntime) ? runRuntime : live;
  };
  const currentRunAgent = (current, agentId) => {
    const member = runAgent(current, agentId);
    if (!member) return member;
    const frozen = member.id === current.manager?.id
      ? getTask(current.taskId)?.managerSnapshot?.runtime
      : member.runtime;
    const runtime = followedRuntime(member.sourceAgentId || member.id, frozen || member.runtime, member.runtime);
    const employee = getAgent(member.sourceAgentId || member.id);
    if (!employee || employee.status === "deleted") return member;
    const { name, description, systemPrompt, capabilities, roleIds = [], color, initials } = employee;
    return { ...member, name, description, systemPrompt, capabilities, roleIds, color, initials,
      roleSnapshots: catalog.roleSnapshotsOf(roleIds), runtime };
  };

  // Append the audit record and deliver the event at its transaction boundary.
  const addEvent = (
    { type, runId = null, actor = { type: "system", name: "Baton" }, message, data = {} },
    recordId = id("evt"),
  ) => {
    const item = {
      id: recordId,
      type,
      runId,
      timestamp: now(),
      actor: clone(actor),
      message: text(message, "事件说明"),
      data: clone(data),
    };
    state.events.push(item);
    save();
    if (type === "run.completed" && data.completion !== "automatic") {
      const task = getTask(getRun(runId)?.taskId);
      if (task) notify({ id: item.id, type, runId, taskId: task.id, title: task.title });
    }
    if (transactionDepth) pendingEvents.push(item);
    else listeners.forEach((listener) => listener(clone(item)));
    return item;
  };
  const definition = (current, nodeId) =>
    getTask(current.taskId)?.workflowSnapshot?.nodes.find((item) => item.id === nodeId);
  const assertNode = (current, nodeId) => {
    if (!definition(current, nodeId)) throw new Error("工作流节点不存在");
  };
  // Include public scheduling metadata only while the delivery is waiting.
  function dispatchView(item) {
    const autoRetry = pendingProviderRetry(item);
    return autoRetry ? { ...item, autoRetry } : item;
  }
  // A task can have several recipients waiting. Surface the earliest due retry.
  function runAutoRetry(run, after = -Infinity) {
    if (!run || !["planning", "running", "review"].includes(run.status)) return null;
    return journal.select("dispatches", "runId", run.id).map(pendingProviderRetry)
      .filter((retry) => retry && Date.parse(retry.nextRetryAt) > after).sort((a, b) =>
        a.nextRetryAt.localeCompare(b.nextRetryAt)
      )[0] || null;
  }
  const taskReadModel = (task) => {
    const { teamId, team, priority, acceptanceCriteria, ...record } = task;
    return clone({
      ...record,
      memberAgentIds: task.memberAgentIds ||
        [...(task.memberSnapshots || []).map((member) => member.id), task.managerSnapshot?.id || task.managerAgentId]
          .filter(Boolean),
    });
  };
  function taskDeletionBlock(taskId) {
    const relatedRuns = journal.select("runs", "taskId", taskId);
    if (
      relatedRuns.some((run) =>
        ["planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused"].includes(run.status) ||
        journal.select("traces", "runId", run.id).some((trace) => trace.status === "running")
      )
    ) return "active_run";
    const runIds = new Set(relatedRuns.map((run) => run.id));
    return [...runIds].some((runId) =>
        journal.select("dispatches", "runId", runId).some((item) =>
          item.interactionOnly && !["done", "cancelled"].includes(item.status)
        )
      )
      ? "active_inquiries"
      : null;
  }

  const context = {
    ...catalog,
    addEvent,
    assertNode,
    beginWait,
    currentRunAgent,
    dispatchView,
    followedRuntime,
    getRole,
    getRun,
    getTask,
    getTeam,
    getTrace,
    journal,
    notify,
    persistence,
    runAgent,
    runAutoRetry,
    runtimeConnectionKey,
    runtimeInstalled,
    save,
    sessionHandover,
    state,
    taskDeletionBlock,
    taskReadModel,
    taskRuns,
    workspaceRoot,
    workspaceRootAuthoritative,
  };
  // Preserve the order of Store methods whose domains interleave at the public entry point.
  const { deleteAgent, ...employeeWrites } = employeeCommands(context);
  const { nextProviderRetryAt, listDispatches, enqueueManagerAssignments, ...dispatchQueue } = dispatchCommands(
    context,
  );
  const { buildTask, ...taskLifecycle } = taskCommands(context);
  const { workspaceRetry, cancelRun, ...runLifecycle } = runCommands(context);
  const { getExecutionLogs, ...consoleEvents } = consoleQueries(context);
  const { workspaceAutomations, ...workspaceAccess } = workspaceAccessCommands(context);
  return {
    ...communicationCommands(state, save, withRoleSnapshot, journal, persistence, notify),
    ...automationCommands(state, journal, persistence),
    ...missionCommands(context),
    ...historyCommands(state, { databasePath, employeeConfiguration, journal, persistence }),
    configurationBlocked() {
      return persistence.configurationBlocked();
    },
    close() {
      this.closeHistory();
      listeners.clear();
      notificationListeners.clear();
      pendingNotifications.length = 0;
      persistence.close();
    },
    // Both handles belong to this instance. The idle HTTP lease spans the two VACUUMs.
    compactStorageDatabases() {
      if (transactionDepth) throw Error("数据库事务尚未结束，请稍后清理");
      const databases = [{ id: "database", ...persistence.compactDatabase() }, {
        id: "history",
        ...this.compactHistoryDatabase(),
      }];
      const net = databases.reduce((sum, item) => sum + item.beforeBytes - item.bytes, 0);
      return { target: "database", freedBytes: Math.max(0, net), details: { databases } };
    },
    // Check persisted active work even if no provider process is currently registered.
    storageCleanupBlock() {
      if (journal.select("dispatches", "status", "claimed", { idsOnly: true }).length) {
        return "任务投递正在执行，请稍后清理";
      }
      if (
        ["claimed", "running"].some((status) =>
          journal.select("communicationDeliveries", "status", status, { idsOnly: true }).length
        )
      ) return "沟通成员正在回复，请稍后清理";
      for (const status of ["planning", "running", "review"]) {
        if (journal.select("runs", "status", status).some((run) => getTask(run.taskId)?.kind === "automation")) {
          return "自动化正在执行，请稍后清理";
        }
      }
      return null;
    },
    // Commit logical removal before touching files so interrupted cleanup is retryable.
    markStorageContentPurged(ids) {
      const at = now();
      return this.transaction(() => {
        for (const id of ids) {
          const row = journal.get("artifacts", id);
          if (row && !row.contentPurgedAt) {
            row.contentPurgedAt = at;
            row.contentPurgeReason = "hidden-artifacts";
          }
        }
      });
    },
    prepareDataReset() {
      if (
        state.runs.some((run) => ["planning", "running", "review"].includes(run.status)) ||
        state.traces.some((trace) => trace.status === "running") ||
        state.dispatches.some((delivery) => delivery.status === "claimed") ||
        state.communicationDeliveries.some((delivery) => ["claimed", "running"].includes(delivery.status))
      ) throw new Error("请先停止正在执行的任务和沟通，再清除数据");
      return state.runs.filter((run) => getTask(run.taskId)?.workspaceManaged).map((run) => ({
        taskId: run.taskId,
        runId: run.id,
        path: resolve(run.workspacePath),
      }));
    },
    ...directoryQueries(context),
    ...consoleEvents,
    transaction(command) {
      if (transactionDepth) return command();
      journal.begin();
      transactionDepth = 1;
      let result;
      try {
        result = command();
        if (result?.then) throw new Error("Store 事务必须同步");
        persistence.save(state, journal);
        journal.commit();
      } catch (error) {
        if (error.committed) journal.commit();
        else journal.rollback();
        pendingEvents.length = 0;
        pendingNotifications.length = 0;
        waitStarts.clear();
        throw error;
      } finally {
        transactionDepth = 0;
      }
      const starts = [...waitStarts.values()];
      waitStarts.clear();
      starts.forEach(deliverWaitStart);
      const events = pendingEvents.splice(0);
      events.forEach((event) =>
        listeners.forEach((listener) => {
          try {
            listener(clone(event));
          } catch { /* A subscriber cannot roll back committed state. */ }
        })
      );
      pendingNotifications.splice(0).forEach(deliverNotification);
      return result;
    },
    ...settingsCommands(context),
    nextProviderRetryAt,
    listDispatches,
    enqueueManagerAssignments,
    ...memberSessionCommands(context),
    ...dispatchQueue,
    ...collaborationCommands(context),
    ...acceptanceCommands(context),
    ...taskDeletionCommands(context),
    getExecutionLogs,
    subscribeWorkspaceChanges(listener) {
      return journal.onCommit((changes) => {
        const topics = new Set();
        for (const name of changes.keys()) {
          if (name === "events") topics.add("console");
          else if (name === "communicationEvents") topics.add("chat-console");
          else if (name.startsWith("communication")) topics.add("chats");
          else if (["tasks", "runs", "dispatches", "traces", "messages", "decisions", "artifacts"].includes(name)) {
            topics.add("tasks");
          } else if (["automations", "automationTriggers"].includes(name)) topics.add("automations");
        }
        if (topics.size) listener(topics);
      });
    },
    snapshot: () => clone(state),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeNotifications(listener) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    addEvent,
    ...directoryLists(context),
    ...runWorkspaceCommands(context),
    ...workflowCommands(context),
    ...employeeWrites,
    ...extensionCommands(context),
    deleteAgent,
    ...roleCommands(context),
    ...teamCommands(context),
    buildTask,
    ...workspaceAccess,
    workspaceRetry,
    workspaceAutomations,
    ...taskLifecycle,
    ...runLifecycle,
    ...traceCommands(context),

    ...messageCommands(context),
    cancelRun,
  };
}
