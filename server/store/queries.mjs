import { TASK_ATTENTION_STATUSES } from "../../client/console-projections.mjs";
import { executionLogs } from "../execution-logs.mjs";
import { clone, consoleAuditProjection } from "./shared.mjs";

// Include only active node summaries in lightweight task lists.
function workflowSummary(task,run) {
  const active=(task.workflowSnapshot.nodes||[]).flatMap(({id,title})=>{
    const status=run?.workflowNodeStatuses?.[id];
    return status==='running'||status==='blocked'?[{id,title,status}]:[];
  });
  return {name:task.workflowSnapshot.name,...(active.length?{active}:{})};
}

// Directory entries reference employees by catalog ID, including the run's manager.
function taskRoster(task, run) {
  let members;
  if (run) {
    const removed = new Set(run.removedParticipantIds);
    members = run.participants.filter(member => member.type === "agent" && !removed.has(member.id))
      .map(({ id, name, color }) => ({ id: id === run.manager.id ? run.manager.sourceAgentId : id, name, color }));
  } else {
    const selected = new Map([...(task.memberSnapshots || []), task.managerSnapshot].filter(Boolean).map(member => [member.id, member]));
    members = Array.from(task.memberAgentIds || selected.keys(), id => {
      const member = selected.get(id);
      return { id, name: member?.name || id, color: member?.color };
    });
  }
  return { members, memberAgentIds: members.map(member => member.id) };
}

// Project attention counts, catalog references and workspace bootstrap data.
export function directoryQueries(
  {
    employeeConfiguration,
    getAgent,
    getRun,
    getTask,
    journal,
    persistence,
    roleView,
    runAutoRetry,
    state,
    taskDeletionBlock,
    taskReadModel,
    taskRuns,
    teamMembers,
  },
) {
  let communicationNotificationCache, catalogCache;
  return {
    // Read only live candidate runs; notification progress lives outside the business database.
    async *attentionWaits() {
      let scanned = 0;
      for (const status of ["awaiting_human", "awaiting_acceptance", "failed"]) {
        for (const runId of journal.select("runs", "status", status, { idsOnly: true })) {
          if (++scanned % 32 === 0) await new Promise((resolve) => setImmediate(resolve));
          const run = getRun(runId);
          if (run?.status !== status) continue;
          const task = getTask(run.taskId);
          if (
            !task || task.archivedAt || ![status, ...(status === "failed" ? ["blocked"] : [])].includes(task.status)
          ) continue;
          let since = run.acceptanceRequest?.requestedAt || task.updatedAt;
          if (status === "failed") since = run.completedAt || task.updatedAt;
          if (status === "awaiting_human") {
            const question = journal.select("dispatches", "runId", runId).filter((d) => d.status === "waiting")
              .map((d) => journal.get("messages", d.waitingMessageId)).find((m) => m?.recipient.type === "human");
            if (!question) continue;
            since = question.createdAt > task.updatedAt ? question.createdAt : task.updatedAt;
          }
          if (status === "awaiting_acceptance" && task.automationId && this.canCompleteRun(run.id)) {
            const automation = journal.get("automations", task.automationId);
            if (automation?.enabled && automation.nextTriggerAt) continue;
            if (automation?.updatedAt > since) since = automation.updatedAt;
          }
          yield { runId, taskId: task.id, title: task.title, status, since: Date.parse(since) };
        }
      }
    },
    // A stable installation identifier scopes navigation independently of the access path.
    getInstallationId() {
      return state.settings.installationId;
    },

    getNavigationNotifications() {
      const communicationVersion = [
        "communicationConversations",
        "communicationMessages",
        "communicationDeliveries",
        "agents",
      ]
        .map((name) => journal.version(name)).join(":");
      if (communicationNotificationCache?.version !== communicationVersion) {
        communicationNotificationCache = {
          version: communicationVersion,
          unreadCount: this.communicationUnreadCount(),
        };
      }
      return {
        taskAttentionCount: persistence.countTasksByStatus(TASK_ATTENTION_STATUSES),
        communicationUnreadCount: communicationNotificationCache.unreadCount,
      };
    },

    getCatalogReferences() {
      const version = ["agents", "roles", "teams", "workflowTemplates", "tasks"].map((name) => journal.version(name))
        .join(":");
      if (catalogCache?.version === version) return clone(catalogCache.value);
      const value = {
        agents: state.agents.filter((item) => item.status !== "deleted").map((
          { id, name, kind, status, description, color, initials, roleIds },
        ) => ({
          id,
          name,
          kind,
          status,
          description: description?.slice(0, 240),
          color,
          initials,
          roleIds: clone(roleIds),
        })),
        roles: state.roles.map(({ id, name }) => ({ id, name })),
        teams: state.teams.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          memberAgentIds: teamMembers(item),
        })),
        workflowTemplates: state.workflowTemplates.map(({ id, name }) => ({ id, name })),
        taskWorkflows: persistence.taskWorkflowReferences(),
      };
      catalogCache = { version, value };
      return clone(value);
    },

    getOverview() {
      const statuses = [
        "awaiting_human",
        "awaiting_acceptance",
        "paused",
        "blocked",
        "failed",
        "planning",
        "running",
        "review",
      ];
      const runs = statuses.flatMap((status) =>
        journal.select("runs", "status", status).filter((run) => getTask(run.taskId)?.kind !== "automation").slice(0, 1)
      ).map((run) => this.getRunSummary(run.id).run);
      const tasks = this.queryDirectory("tasks", { page: 1, pageSize: 3 }).items;
      const logs = this.getExecutionLogs({ source: "task", limit: 6 }).items.reverse(),
        events = logs.map((row) => ({
          id: row.id,
          timestamp: row.timestamp,
          type: row.type,
          message: row.message,
          actor: { name: row.name },
          data: {},
        }));
      return {
        overviewCounts: persistence.overviewCounts(),
        runs,
        tasks,
        events,
        teams: state.teams.length ? [this.getDirectoryItem("teams", state.teams[0].id)] : [],
      };
    },

    memoryContextName({scope,contextId}) {
      if(scope==='task')return getTask(contextId)?.title ?? null;
      if(scope==='communication')return journal.get('communicationConversations',contextId)?.name ?? null;
      return null;
    },

    getDirectoryItem(name, id) {
      const item = journal.get(name, id);
      if (!item || name === "agents" && item.status === "deleted") throw new Error(name === "tasks" ? "当前工作区找不到此任务，请核对任务 ID 和工作区" : "目录记录不存在");
      if (name === "agents") return employeeConfiguration(item);
      if (name === "roles") return roleView(item);
      if (name === "tasks") {
        const runs = taskRuns(id);
        return { ...taskReadModel(item), ...taskRoster(item, runs[0]), runs: runs.map(({ id, taskId, status, idlePatrolStopped }) => ({ id, taskId, status, ...(status === "paused" && idlePatrolStopped && {idlePatrolStopped:true}) })) };
      }
      if (name === "teams") {
        return clone({
          ...item,
          memberAgentIds: teamMembers(item),
          members: teamMembers(item).map((id) => employeeConfiguration(getAgent(id))),
        });
      }
      return clone(item);
    },

    queryDirectory(name, query = {}) {
      if (name === "tasks" && query.project && query.project !== "none" && !journal.get("projects", query.project)) throw new Error("项目不存在");
      const page = persistence.queryEntities(name, query);
      page.items = page.items.map((id) => {
        if (name === "tasks") {
          const task = getTask(id), runs = taskRuns(id);
          return {
            id,
            title: task.title,
            projectId: task.projectId ?? null,
            objective: task.objective.slice(0, 240),
            status: task.status,
            autoRetry: runAutoRetry(runs[0]),
            workspaceKind: task.workspaceManaged ? "managed" : "legacy",
            ...taskRoster(task, runs[0]),
            workflowTemplateId: task.workflowTemplateId,
            workflowSnapshot: workflowSummary(task,runs[0]),
            pinnedAt: task.pinnedAt || null,
            archivedAt: task.archivedAt,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
            deletionBlockedBy: taskDeletionBlock(id),
            runs: runs.map(({ id, taskId, status, idlePatrolStopped }) => ({ id, taskId, status, ...(status === "paused" && idlePatrolStopped && {idlePatrolStopped:true}) })),
          };
        }
        const item = this.getDirectoryItem(name, id);
        if (name === "workflowTemplates") {
          item.referenceCount = journal.select("tasks", "workflowTemplateId", id).length;
        }
        return item;
      });
      return page;
    },

    getBootstrap({ light = false } = {}) {
      if (light) return { installationId: state.settings.installationId, ...this.getNavigationNotifications() };
      const tasks = state.tasks.filter((task) => task.kind !== "automation").map((task) => ({
        id: task.id,
        projectId: task.projectId ?? null,
        title: task.title,
        objective: task.objective.slice(0, 240),
        status: task.status,
        workspaceKind: task.workspaceManaged ? "managed" : "legacy",
        ...taskRoster(task, taskRuns(task.id)[0]),
        workflowTemplateId: task.workflowTemplateId,
        workflowSnapshot: workflowSummary(task,taskRuns(task.id)[0]),
        archivedAt: task.archivedAt,
        deletionBlockedBy: taskDeletionBlock(task.id),
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      }));
      const taskById = new Map(tasks.map((task) => [task.id, task]));
      const counts = new Map(
        state.runs.map((run) => [run.id, { traceCount: 0 }]),
      );
      for (const trace of state.traces) if (counts.has(trace.runId)) counts.get(trace.runId).traceCount++;
      return {
        installationId: state.settings.installationId,
        communicationUnreadCount: this.listCommunications().reduce((sum, item) => sum + item.unreadCount, 0),
        tasks: clone(tasks),
        runs: state.runs.filter((run) => taskById.has(run.taskId)).map((run) => ({
          id: run.id,
          taskId: run.taskId,
          status: run.status,
          startedAt: run.startedAt,
          completedAt: run.completedAt,
          task: clone(taskById.get(run.taskId)),
          ...counts.get(run.id),
        })),
        agents: this.listAgents(),
        roles: this.listRoles(),
        teams: this.listTeams(),
        workflowTemplates: this.listWorkflowTemplates(),
        events: state.events.filter((event) =>
          !event.type.startsWith("automation.") && (!event.runId || taskById.has(getRun(event.runId)?.taskId))
        ).slice(-6).map((event) => ({
          id: event.id,
          type: event.type,
          runId: event.runId,
          actor: clone(event.actor),
          timestamp: event.timestamp,
          message: event.message.slice(0, 240),
          data: {},
        })),
      };
    },
  };
}

// Read paged execution logs and their public console references.
export function consoleQueries({ getRun, getTrace, journal, persistence }) {
  return {
    getConsoleContentReference(runId, eventId) {
      const row = journal.get("events", eventId),
        event = row?.runId === runId && row.type === "runtime.event" && row.data?.auditVersion === 2 ? row : null;
      const trace = event && getTrace(event.data.traceId);
      const reference = event?.data?.contentRef;
      if (!getRun(runId) || !trace || trace.runId !== runId || trace.agentId !== event.actor?.id || !reference) {
        throw new Error("执行内容不存在或当时未保存");
      }
      const prefix = `runs/${runId}/traces/${trace.id}/`;
      if (
        !reference.storagePath?.startsWith(prefix) ||
        !/^content-[0-9a-f-]{36}\.json$/.test(reference.storagePath.slice(prefix.length)) ||
        !/^[0-9a-f]{64}$/.test(reference.sha256) || !Number.isInteger(reference.bytes) || reference.bytes < 1 ||
        reference.bytes > 300000
      ) throw new Error("执行内容关联无效");
      return clone(reference);
    },

    getConsoleEvents(runId, { agentId, traceId = null, before = null, limit = 200 } = {}) {
      const current = getRun(runId);
      if (!current || !current.participants.some((member) => member.type === "agent" && member.id === agentId)) {
        throw new Error("Run 成员不存在");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("日志页大小必须在 1 至 500 之间");
      const trace = traceId ? getTrace(traceId) : null;
      if (traceId && (!trace || trace.runId !== runId || trace.agentId !== agentId)) {
        throw new Error("Trace 不属于当前成员");
      }
      const result = persistence.consolePage(runId, agentId, { traceId, before, limit });
      return {
        ...result,
        events: result.events.map(consoleAuditProjection),
        traces: [...new Set([...result.events.map((event) => event.data?.traceId), traceId].filter(Boolean))].map(
          (id) => getTrace(id),
        ).filter(Boolean).map((trace) =>
          clone(trace.runtime ? { ...trace, agent: { id: trace.agentId, runtime: trace.runtime } } : trace)
        ),
      };
    },

    getExecutionLogs(query = {}) {
      const page = persistence.executionLogPage(query),
        sample = {
          events: [],
          communicationEvents: [],
          runs: [],
          tasks: [],
          communicationConversations: [],
          communicationDeliveries: [],
        };
      const seen = new Map();
      const include = (name, id) => {
        if (!id) return;
        let ids = seen.get(name);
        if (!ids) seen.set(name, ids = new Set());
        if (ids.has(id)) return;
        ids.add(id);
        const row = journal.get(name, id);
        if (row) sample[name].push(row);
        return row;
      };
      for (const { collection, event } of page.rows) {
        sample[collection].push(event);
        if (collection === "events") {
          const run = include("runs", event.runId) || getRun(event.runId);
          if (run) include("tasks", run.taskId);
        } else {
          include("communicationConversations", event.conversationId);
          include("communicationDeliveries", event.deliveryId);
        }
      }
      const result = executionLogs(sample, { ...query, before: null });
      return { ...result, hasMore: page.hasMore };
    },
  };
}

// List current employees, teams, tasks, workflows and timeline events.
export function directoryLists({ employeeConfiguration, getAgent, journal, state, taskReadModel, taskRuns, teamMembers }) {
  return {
    listAgents: () => state.agents.filter((item) => item.status !== "deleted").map(employeeConfiguration),
    listTeams: () =>
      clone(state.teams.map((item) => {
        const { managerAgentId, ...team } = item, memberAgentIds = teamMembers(item);
        return {
          ...team,
          memberAgentIds,
          members: memberAgentIds.map((value) => ({ ...employeeConfiguration(getAgent(value)), type: "agent" })),
        };
      })),
    listTasks: () => state.tasks.filter((task) => task.kind !== "automation")
      .map(task => ({ ...taskReadModel(task), ...taskRoster(task, taskRuns(task.id)[0]) })),
    listWorkflowTemplates: () => clone(state.workflowTemplates),
    timeline: (runId = null) => clone(runId ? journal.select("events", "runId", runId) : state.events),
  };
}
