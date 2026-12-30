import { workflowNodes } from '../../client/workflow-description.mjs';
import { timelineQuery, timelineRows } from "../run-timeline.mjs";
import { clarificationMessage, clone, consoleAuditProjection } from "./shared.mjs";
import { taskCreationRecord } from "../../client/console-projections.mjs";
import { usageReport } from "../usage.mjs";

// Read Run history and artifact versions and record per-trace usage.
export function runWorkspaceCommands(
  {
    currentRunAgent,
    dispatchView,
    getAgent,
    getRun,
    getTask,
    getTrace,
    journal,
    persistence,
    save,
    state,
    taskDeletionBlock,
    taskReadModel,
  },
) {
  // Resolve the scheduling and execution records for a page of messages.
  function collaborationWorkspace(current, selected) {
    const runId = current.id;
    const included = new Map(selected.map((id) => [id, journal.get("messages", id)]));
    for (const item of [...included.values()]) {
      if (item.replyToMessageId) {
        const question = journal.get("messages", item.replyToMessageId);
        if (question?.runId === runId) included.set(question.id, question);
      }
    }
    for (const id of persistence.collaborationAnswers(runId, selected)) included.set(id, journal.get("messages", id));
    if ([...included.values()].some(message => !message.sequence)) {
      const ids = journal.select('messages','runId',runId,{idsOnly:true});
      ids.forEach((id,index) => {
        if (included.has(id)) included.set(id,{...included.get(id),sequence:index+1});
      });
    }
    const context = persistence.collaborationContext(
      runId,
      [...included.keys()],
      [...included.values()].map((item) => item.traceId).filter(Boolean),
    );
    const dispatches = context.dispatchIds.map((id) => journal.get("dispatches", id)),
      events = context.eventIds.map((id) => journal.get("events", id));
    const traces = new Map(
      [...included.values()].filter((item) => item.traceId).map((item) => [item.traceId, getTrace(item.traceId)]),
    );
    for (const delivery of dispatches) {
      for (const id of delivery.traceIds || []) {
        const trace = getTrace(id);
        if (trace) traces.set(id, trace);
      }
    }
    return {
      run: {
        id: runId,
        participants: current.participants.map(member => member.type === 'agent' ? currentRunAgent(current, member.id) || member : member),
        manager: currentRunAgent(current, current.manager.id) || current.manager,
        task: { kind: getTask(current.taskId).kind, workflowSnapshot: getTask(current.taskId).workflowSnapshot },
      },
      messages: [...included.values()].map(clarificationMessage),
      dispatches: dispatches.map(dispatchView),
      traces: [...traces.values()].filter(Boolean),
      events,
      artifacts: [],
    };
  }
  return {
    listRuns: () =>
      clone(
        state.runs.map((item) => ({
          ...item,
          task: taskReadModel(getTask(item.taskId)),
          traceCount: journal.select("traces", "runId", item.id).length,
        })),
      ),
    getRun(runId) {
      const item = getRun(runId);
      if (!item) throw new Error("Run 不存在");
      return clone(item);
    },

    getTask(taskId) {
      const item = getTask(taskId);
      if (!item) throw new Error("任务不存在");
      return taskReadModel(item);
    },

    getRunAgent(runId, agentId) {
      return clone(currentRunAgent(getRun(runId), agentId));
    },

    getRunTask(runId) {
      const current = getRun(runId);
      if (!current) throw new Error("Run 不存在");
      const task = getTask(current.taskId);
      return clone({
        ...taskReadModel(task),
        memberAgentIds: current.participants.filter((item) =>
          item.type === "agent" && !(current.removedParticipantIds || []).includes(item.id)
        ).map((item) => item.id),
        taskWorkspacePath: task.workspacePath,
        workspacePath: current.workspacePath || task.workspacePath,
        deletionBlockedBy: taskDeletionBlock(task.id),
      });
    },
    // Scheduling needs facts, not the UI's expanded history or employee configuration.
    hasRunTraces(runId) {
      return journal.select("traces", "runId", runId, { idsOnly: true }).length > 0;
    },

    getRunMessage(runId, messageId) {
      const item = journal.get("messages", messageId);
      return clone(item?.runId === runId ? item : null);
    },

    latestRunMessageId(runId) {
      return journal.select("messages", "runId", runId, { last: 1 })[0]?.id || null;
    },

    getPreviousArtifactVersion(runId, artifactId) {
      const current = this.getRunArtifact(runId, artifactId);
      if (!current || current.deleted || current.version < 2) return null;
      const previousId = persistence.artifactVersionId(runId, current.name, current.version - 1);
      return previousId ? this.getRunArtifact(runId, previousId) : null;
    },

    getRunArtifact(runId, artifactId) {
      const item = journal.get("artifacts", artifactId);
      return clone(item?.runId === runId ? item : null);
    },

    // The invocation binds the run and the participant. No caller-selected scope.
    currentTaskQuery(runId, taskId, memberId, tool, args) {
      const run = getRun(runId);
      if (!run || run.taskId !== taskId || !run.participants.some(p => p.id === memberId && p.type === 'agent') ||
          run.removedParticipantIds?.includes(memberId)) throw Error('历史记录不存在或不可访问');
      const task = getTask(taskId);
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('历史查询参数无效');
      if (tool === 'read_task' && !Object.keys(args).length) {
        const work = journal.select('dispatches','runId',runId);
        const counts = {done:0,claimed:0,queued:0,waiting:0,failed:0,cancelled:0};
        const active = new Map();
        for (const row of work) {
          counts[row.status] = (counts[row.status] || 0) + 1;
          if (['done','cancelled'].includes(row.status)) continue;
          if (!active.has(row.recipientAgentId)) active.set(row.recipientAgentId,[]);
          active.get(row.recipientAgentId).push({node:row.workflowNodeId, purpose:row.purpose, status:row.status});
        }
        const members = run.participants.filter(p => p.type === 'agent' && !run.removedParticipantIds?.includes(p.id))
          .map(({id,name}) => {
            const jobs = active.get(id) || [];
            const status = ['claimed','waiting','queued','failed'].find(s => jobs.some(j=>j.status === s));
            return {id,name,role:id === run.manager.id ? 'manager' : 'member',
              status:status === 'claimed' ? 'running' : status || 'idle', jobs};
          });
        return {taskId,runId,title:task.title,status:run.status,
          nodes:workflowNodes(task.workflowSnapshot,run),
          progress:{dispatches:counts,latestReport:persistence.acceptanceReport(run)?.slice(0,1000)},members};
      }
      if (tool !== 'read_collaboration' || Object.keys(args).some(k=>!['before','limit'].includes(k)) ||
          ('before' in args && (typeof args.before !== 'string' || !args.before)) ||
          ('limit' in args && (!Number.isInteger(args.limit) || args.limit<1 || args.limit>20))) throw Error('历史查询参数无效');
      const page = this.getRunCollaboration(runId,{before:args.before,limit:args.limit ?? 10});
      const rows = new Map(page.workspace.messages.map(row=>[row.id,row]));
      const creation = taskCreationRecord({manager:run.manager,task});
      const items = page.selected.map(id => {
        if (creation && id === creation.id) return {id,at:creation.timestamp,kind:'task_created',from:'用户',to:creation.to,content:creation.content};
        const row = rows.get(id);
        return {id,traceId:row.traceId ?? null,sequence:row.sequence,at:row.createdAt,kind:row.kind,from:row.sender.name,to:row.recipient?.name,
          replyTo:row.replyToMessageId,content:row.content,...(row.clarification && {clarification:row.clarification}),...(row.clarificationAnswer && {clarificationAnswer:row.clarificationAnswer}),attachments:row.attachments?.map(file=>file.name)};
      });
      return {runId,items,hasMore:page.hasMore,nextBefore:page.hasMore ? page.nextBefore : null};
    },

    getRunExecutionContext(runId, { forPrompt = false } = {}) {
      if (!getRun(runId)) throw new Error("Run 不存在");
      return {
        ...(forPrompt ? {} : { traces: journal.select("traces", "runId", runId, { last: 18 }).map((
          { id, workflowNodeId, agentId, type, status, error },
        ) => ({ id, workflowNodeId, agentId, type, status, error })),
        dispatches: journal.select("dispatches", "runId", runId).filter((item) =>
          !["done", "cancelled"].includes(item.status)
        ).map(({ id, recipientAgentId, workflowNodeId, purpose, status }) => ({
          id,
          recipientAgentId,
          workflowNodeId,
          purpose,
          status,
        })), pendingQuestions: this.pendingQuestions(runId),
        decisions: journal.select("decisions", "runId", runId).map((item) => clone(item)),
        }),
        artifacts: persistence.visibleArtifactIds(runId).map((id) => journal.get("artifacts", id)).map((
          { name, deleted, sha256, bytes },
        ) => ({ name, deleted, sha256, bytes })),
      };
    },
    // Scope checks precede aggregation so an unknown ID never returns a misleading zero.
    getUsage(scope = {}, query = {}) {
      if (scope.taskId && !getTask(scope.taskId)) throw Error("任务不存在");
      if (scope.runId && getRun(scope.runId)?.taskId !== scope.taskId) throw Error("Run 不属于当前任务");
      if (scope.agentId && !getAgent(scope.agentId)) throw Error("员工不存在");
      if (scope.automationId && !journal.get("automations", scope.automationId)) throw Error("自动化不存在");
      if (scope.taskId && !scope.runId && !scope.automationId && !scope.agentId && !Object.keys(query).length) return persistence.taskUsageReport(scope.taskId);
      return usageReport(persistence, scope, query);
    },
    // Replace the last observed snapshot even when cancellation has already changed status.
    recordTraceUsage(traceId, usage, cumulative) {
      const trace = getTrace(traceId);
      if (!trace || trace.runtime?.provider !== usage.provider) throw Error("调用用量与 Trace 不匹配");
      trace.usage = { ...clone(usage), scope: "invocation" };
      if (cumulative) {
        const session = getRun(trace.runId).memberSessions?.[trace.agentId];
        if (session?.lastTraceId === traceId && session.sessionId === trace.providerSessionId) {
          session.usageBaseline = clone(cumulative);
        }
      }
      save();
    },

    getRunSummary(runId) {
      const current = getRun(runId);
      if (!current) throw new Error("Run 不存在");
      const traceCounts = persistence.traceCounts(runId), latest = new Map();
      for (const member of current.participants.filter((item) => item.type === "agent")) {
        const id = persistence.findEntities("traces", { runId, agentId: member.id }, { last: true, limit: 1 })[0];
        if (id) latest.set(member.id, getTrace(id));
      }
      const acceptanceId = current.acceptanceRequest?.traceId;
      if (acceptanceId && !Array.from(latest.values()).some((t) => t.id === acceptanceId)) {
        const trace = getTrace(acceptanceId);
        if (trace) latest.set(acceptanceId, trace);
      }
      const dispatches = ["queued", "claimed", "waiting", "failed"].flatMap((status) =>
        journal.select("dispatches", "status", status)
      ).filter((item) => item.runId === runId);
      if (current.failure?.dispatchId && !dispatches.some((item) => item.id === current.failure.dispatchId)) {
        const item = journal.get("dispatches", current.failure.dispatchId);
        if (item) dispatches.push(item);
      }
      return clone({
        run: {
          ...current,
          participants: current.participants.map((member) =>
            member.type === "agent" ? currentRunAgent(current, member.id) || member : member
          ),
          manager: currentRunAgent(current, current.manager.id) || current.manager,
          task: this.getRunTask(runId),
          traceCounts,
          traceCount: Object.values(traceCounts).reduce((n, value) => n + value, 0),
          acceptanceReport: persistence.acceptanceReport(current),
        },
        providerRetryHistory: persistence.providerRetryHistory(runId).map((row) => ({
          ...row,
          recipientAgentId: journal.get("dispatches", row.dispatchId)?.recipientAgentId,
        })),
        traces: [...latest.values()],
        dispatches: dispatches.map(dispatchView),
        pendingQuestions: this.pendingQuestions(runId),
        artifacts: [],
        messages: [],
        decisions: [],
        events: [],
        failureEvents: [],
        deletedAgentIds: state.agents.filter((item) => item.status === "deleted").map((item) => item.id),
      });
    },

    // Same public record set and journal ordering as collaborationPage, without
    // UI paging, related trace hydration or a member's unread watermark.
    runHandoverRecords(runId) {
      const run = getRun(runId);
      const creation = taskCreationRecord({manager:run.manager, task:getTask(run.taskId)});
      const records = journal.select("messages", "runId", runId)
        .filter(message => ["human", "agent"].includes(message.sender?.type))
        .map(({id, createdAt, kind, sender, recipient, replyToMessageId, content, attachments, questionType, routingReason},i) =>
          ({id, sequence:i+1, createdAt, kind, sender, recipient, replyToMessageId, content, attachments, questionType, routingReason}));
      if (creation) records.unshift({id:creation.id, createdAt:creation.timestamp, kind:"task_created", from:creation.from, to:creation.to, content:creation.content});
      return clone(records);
    },

    getRunCollaboration(runId, { before = null, limit = 30, human = false } = {}) {
      const current = getRun(runId);
      if (!current) throw new Error("Run 不存在");
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("协作分页大小必须在 1 至 100 之间");
      const task = getTask(current.taskId);
      const facts = { id:task.id, createdAt:task.createdAt, objective:task.objective, attachments:task.attachments, kind:task.kind, managerSnapshot:{name:task.managerSnapshot?.name} };
      const creation = taskCreationRecord({manager:current.manager, task:facts});
      const beforeCreation = Boolean(creation && before === creation.id);
      const page = persistence.collaborationPage(runId, { before:beforeCreation ? null : before, limit, human });
      const workspace = collaborationWorkspace(current, beforeCreation ? [] : page.selected);
      if (!creation) return clone({...page, workspace});
      const total = page.total + 1;
      if (beforeCreation) return {workspace, selected:[], total, hasMore:false, nextBefore:null};
      if (page.hasMore || page.selected.length === limit) return clone({...page, total, hasMore:true, workspace});
      Object.assign(workspace.run.task, facts);
      return clone({...page, total, selected:[creation.id,...page.selected], nextBefore:creation.id, workspace});
    },

    getRunTimeline(runId, options = {}) {
      const run = getRun(runId);
      if (!run) throw new Error("Run 不存在");
      const query = timelineQuery(options);
      const { selected, ...pagination } = persistence.runTimelinePage(runId, query);
      const messageIds = selected.filter((row) => row.collection === "messages").map((row) => row.id);
      const workspace = messageIds.length ? collaborationWorkspace(run, messageIds) : null;
      const events = persistence.runTimelineEvents(
        runId,
        selected.filter((row) => row.collection === "events").map((row) => row.id),
      );
      const get = (collection, id) => collection === "events" ? events.get(id) : journal.get(collection, id);
      return { ...pagination, items: timelineRows(selected, run, workspace, get) };
    },

    getRunArtifacts(runId, { before = null, limit = 20 } = {}) {
      if (!getRun(runId)) throw new Error("Run 不存在");
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("分页大小无效");
      const { ids, ...page } = persistence.artifactPage(runId, before, limit);
      return { ...page, items: ids.map((id) => clone(journal.get("artifacts", id))), nextBefore: ids.at(-1) || null };
    },

    getRunTrace(runId, traceId) {
      const trace = getTrace(traceId);
      if (!trace || trace.runId !== runId) throw new Error("Trace 不属于当前 Run");
      return clone(trace);
    },

    getRunWorkspace(runId, { summary = false } = {}) {
      const current = getRun(runId);
      if (!current) throw new Error("Run 不存在");
      const traces = journal.select("traces", "runId", runId).map((item) => ({
        ...item,
        agent: {
          id: item.agentId,
          name: item.agentName ?? current.participants.find((member) => member.id === item.agentId)?.name,
          ...(item.runtime ? { runtime: item.runtime } : {}),
        },
      }));
      const artifacts = persistence.visibleArtifactIds(runId).map((id) => journal.get("artifacts", id)).map((
        item,
      ) => (summary ? { ...item } : {
        ...item,
        trace: getTrace(item.traceId),
        agent: {
          id: item.ownerAgentId,
          name: current.participants.find((member) => member.id === item.ownerAgentId)?.name,
        },
      }));
      return clone({
        deletedAgentIds: state.agents.filter((item) => item.status === "deleted").map((item) => item.id),
        failureEvents: journal.select("events", "runId", runId).filter((event) => event.type === "trace.failed").slice(
          -20,
        ).map(consoleAuditProjection),
        pendingQuestions: this.pendingQuestions(runId),
        dispatches: this.listDispatches(runId),
        run: {
          ...current,
          participants: current.participants.map((member) =>
            member.type === "agent" ? currentRunAgent(current, member.id) || member : member
          ),
          manager: currentRunAgent(current, current.manager.id) || current.manager,
          task: this.getRunTask(runId),
          acceptanceReport: persistence.acceptanceReport(current),
        },
        traces,
        artifacts,
        messages: journal.select("messages", "runId", runId).map((row,i)=>({...clarificationMessage(row),sequence:i+1})),
        decisions: journal.select("decisions", "runId", runId),
        events: journal.select("events", "runId", runId).filter(
          (item) => (!summary ||
            [
              "dispatch.retry_scheduled",
              "dispatch.retry_requested",
              "dispatch.retry_stopped",
              "dispatch.escalated",
              "dispatch.coordination_followups_settled",
              "session.reset",
              "session.runtime_changed",
              "run.completed",
              "run.awaiting_acceptance",
              "run.acceptance_reopened",
              "run.recovered",
              "run.cancelled",
              "run.paused",
              "run.resumed",
              "run.inquiries_cancelled",
              "run.failed",
              "run.retry_requested",
              "run.orchestration_retry_requested",
              "run.reassessment_requested",
            ].includes(item.type)),
        ),
      });
    },
  };
}
