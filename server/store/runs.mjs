import { clone, humanMember, id, now, soleRunningNode, text } from "./shared.mjs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

const taskTransitions = {
  backlog: ["planning", "cancelled"],
  planning: ["running", "paused", "blocked", "cancelled"],
  running: ["review", "awaiting_human", "paused", "blocked", "cancelled"],
  awaiting_human: ["running", "review", "paused", "blocked", "cancelled"],
  review: ["awaiting_acceptance", "running", "paused", "blocked", "cancelled"],
  paused: ["running", "awaiting_human", "review", "cancelled"],
  blocked: ["running", "cancelled"],
  awaiting_acceptance: ["done", "running", "cancelled"],
  done: [],
  cancelled: [],
};
const runTransitions = {
  planning: ["running", "paused", "failed", "cancelled"],
  running: ["review", "awaiting_human", "paused", "failed", "cancelled"],
  awaiting_human: ["running", "review", "paused", "failed", "cancelled"],
  review: ["awaiting_acceptance", "running", "paused", "failed", "cancelled"],
  paused: ["running", "awaiting_human", "review", "cancelled"],
  awaiting_acceptance: ["completed", "running", "cancelled"],
  completed: [],
  failed: ["running", "cancelled"],
  cancelled: [],
};

// Start, recover, pause, resume and cancel Runs.
export function runCommands(
  {
    addEvent,
    assertNode,
    assertRuntimeEnabled,
    beginWait,
    followedRuntime,
    getAgent,
    getRun,
    getTask,
    journal,
    notify,
    save,
    state,
    withRoleSnapshot,
  },
) {
  // Find failed traces still eligible for manual recovery.
  function recoverableFailedTraces(runId) {
    const current = getRun(runId);
    return journal.select("traces", "runId", runId).filter((trace) => {
      if (trace.runId !== runId || trace.status !== "failed" || trace.type === "inquiry") return false;
      const delivery = journal.select("dispatches", "runId", runId).find((item) => item.traceIds.includes(trace.id));
      if (current.failure?.dispatchId && delivery?.id !== current.failure.dispatchId) return false;
      return !delivery ||
        (!delivery.interactionOnly && !delivery.escalatedAt && !delivery.manualStopMessageId && ["cancelled", "queued"].includes(delivery.status) &&
          delivery.traceIds.at(-1) === trace.id);
    });
  }
  // Select recoverable failures from business deliveries.
  function failedBusinessTraces(runId) {
    return recoverableFailedTraces(runId).filter((trace) =>
      ["node", "instruction", "consultation"].includes(trace.type)
    );
  }
  // Resume the exact failed delivery and retain its member session.
  function resumeFailedRun(current, task, nodeId, dedupeKey, event, enqueue) {
    if (
      journal.select("traces", "runId", current.id).some((trace) => trace.status === "running") ||
      journal.select("dispatches", "runId", current.id).some((item) => item.status === "claimed")
    ) throw new Error("仍有活跃执行，不能重新启动失败 Run");
    const failedTrace = recoverableFailedTraces(current.id).filter((trace) => trace.workflowNodeId === nodeId).at(-1);
    const deliveries = journal.select("dispatches", "runId", current.id);
    const original = failedTrace && deliveries.find((item) => item.traceIds.includes(failedTrace.id));
    // The requested node/manager identifies the current error. Other workers may
    // have failed while draining the same Run. Only replay their last failed turn.
    const peers = deliveries.filter((item) => {
      if (item.id === original?.id || item.status !== "cancelled" || !item.lastError ||
          item.manualStopMessageId || item.interactionOnly || item.escalatedAt) return false;
      const trace = journal.get("traces", item.traceIds.at(-1));
      return trace?.status === "failed" && trace.type !== "inquiry";
    });
    current.completedAt = null;
    current.failure = null;
    current.status = "running";
    current.waitingConversationId = null;
    current.waitingNodeId = null;
    current.waitingAgentId = null;
    task.status = "running";
    task.updatedAt = now();
    // Resume the exact delivery so inbox references, consultation parents and the
    // member's native session survive. Other pending work remains in the queue.
    let dispatch = original;
    if (!dispatch && failedTrace) {
      dispatch = enqueue(current.id, {
        recipientAgentId: failedTrace.agentId,
        workflowNodeId: nodeId,
        purpose: failedTrace.type,
        messageIds: current.pendingMessageIds || [],
        dedupeKey,
      });
    } else if (!dispatch) {
      dispatch = deliveries.find((item) =>
        item.status === "queued" && !item.interactionOnly
      ) ||
        enqueue(current.id, {
          recipientAgentId: current.manager.id,
          workflowNodeId: nodeId,
          purpose: "manager",
          messageIds: current.pendingMessageIds || [],
          dedupeKey,
        });
    }
    const batch = [dispatch, ...peers];
    const dispatchIds = batch.map(item => item.id);
    for (const item of batch) {
      item.status = "queued";
      item.updatedAt = now();
      item.routingCorrectionCount = 0;
      item.autoRetryCount = 0;
      item.nextRetryAt = null;
      item.continueRequested = true;
    }
    // A previous recovery can still have an employee waiting for a consultation.
    current.retryingDispatchIds = [...new Set([...(current.retryingDispatchIds || []), ...dispatchIds])];
    addEvent({
      ...event,
      runId: current.id,
      actor: humanMember,
      data: {
        ...event.data,
        dispatchIds,
        failedTraceIds: [...new Set([...event.data.failedTraceIds, ...peers.map(item => item.traceIds.at(-1))])],
        dispatchId: dispatch.id,
        recipientAgentId: dispatch.recipientAgentId,
        cancelledDispatchIds: [],
      },
    });
    return clone(current);
  }
  return {
    workspaceRetry(runId) {
      const nodeId = failedBusinessTraces(runId).at(-1)?.workflowNodeId;
      return nodeId ? this.retryFailedNode(runId, nodeId) : this.retryFailedOrchestration(runId);
    },

    createRun(taskId) {
      const currentTask = getTask(taskId);
      if (!currentTask || currentTask.status !== "backlog") throw new Error("Task 不能启动新的 Run");
      const sourceManager = currentTask.managerSnapshot;
      if (
        !sourceManager?.id || sourceManager.id !== currentTask.managerAgentId ||
        !Array.isArray(currentTask.memberSnapshots)
      ) throw new Error("任务缺少冻结成员或负责经理，请重新创建任务");
      const frozen = [sourceManager, ...currentTask.memberSnapshots];
      if (frozen.some((employee) => getAgent(employee.id)?.status === "deleted")) {
        throw new Error("任务尚未开始且有成员已删除，请重新选择成员创建任务");
      }
      // Check the Runtime each member will actually use: a reconfigured employee is followed.
      for (const employee of currentTask.memberSnapshots) {
        assertRuntimeEnabled(followedRuntime(employee.id, employee.runtime));
      }
      assertRuntimeEnabled(followedRuntime(sourceManager.id, sourceManager.runtime, currentTask.managerRuntime));
      const manager = {
        ...withRoleSnapshot(clone(sourceManager)),
        id: id("manager"),
        sourceAgentId: sourceManager.id,
        runtime: clone(currentTask.managerRuntime),
      };
      const participants = [
        ...currentTask.memberSnapshots.map((item) => ({ ...withRoleSnapshot(clone(item)), type: "agent" })),
        { ...manager, type: "agent" },
        ...(currentTask.kind === "automation" ? [] : [clone(humanMember)]),
      ];
      const runId = id("run"),
        item = {
          id: runId,
          workspacePath: currentTask.workspaceManaged
            ? resolve(currentTask.workspacePath, runId)
            : currentTask.workspacePath,
          taskId,
          manager,
          participants,
          status: "running",
          workflowNodeStatuses: {},
          waitingConversationId: null,
          waitingNodeId: null,
          waitingAgentId: null,
          pendingMessageIds: [],
          startedAt: now(),
          completedAt: null,
          failure: null,
          summary: null,
          deliveryReview: null,
        };
      state.runs.push(item);
      currentTask.status = "running";
      save();
      return clone(item);
    },

    updateRun(runId, patch = {}) {
      if (patch.status === "completed") throw new Error("完成必须由人类确认");
      const current = getRun(runId);
      if (!current) throw new Error("Run 不存在");
      if (patch.status === "awaiting_human" && getTask(current.taskId).kind === "automation") {
        throw new Error("自动化不等待人类澄清");
      }
      if (patch.status && patch.status !== current.status && !runTransitions[current.status]?.includes(patch.status)) {
        throw new Error(`Run 不能从 ${current.status} 变更为 ${patch.status}`);
      }
      Object.assign(current, clone(patch));
      save();
      return clone(current);
    },

    setTaskStatus(taskId, status) {
      if (status === "done") throw new Error("完成必须由人类确认");
      const current = getTask(taskId);
      if (!current || (status !== current.status && !taskTransitions[current.status]?.includes(status))) {
        throw new Error("Task 状态变更不合法");
      }
      current.status = status;
      current.updatedAt = now();
      save();
      return clone(current);
    },

    getRunRecoveryPlan(runId) {
      const current = getRun(runId);
      const empty = { shouldExecute: false, interruptedTraceIds: [], recoveredDispatchIds: [] };
      if (!current || getTask(current.taskId).archivedAt) return empty;
      const deliveries = journal.select("dispatches", "runId", runId);
      const pending = deliveries.filter((item) => ["queued", "claimed"].includes(item.status));
      const inquiryPending = pending.some((item) => item.interactionOnly);
      const inquiryReady = pending.some((item) =>
        item.interactionOnly &&
        (item.status === "claimed" || !item.nextRetryAt || Date.parse(item.nextRetryAt) <= Date.now())
      );
      const businessActive = ["planning", "running", "review"].includes(current.status);
      // A waiting human question is not work. Legacy agent consultations still
      // need initializeDispatches to materialize their recorded recipient.
      const waitingWork = current.status === "awaiting_human" && !this.hasPendingHumanQuestion(runId) &&
        (pending.length > 0 || (!deliveries.length && current.waitingAgentId));
      const recoverBusiness = businessActive || ["awaiting_human", "paused", "failed"].includes(current.status);
      const recoverableDispatches = deliveries.filter((item) =>
        item.status === "claimed" && (recoverBusiness || item.interactionOnly)
      );
      return {
        shouldExecute: current.status !== "failed" && !this.hasPendingHumanQuestion(runId) &&
          Boolean(businessActive || waitingWork || inquiryReady),
        interruptedTraceIds: journal.select("traces", "runId", runId).filter((trace) =>
          trace.status === "running" &&
          (recoverBusiness ||
            (inquiryPending && deliveries.some((item) => item.interactionOnly && item.traceIds.includes(trace.id))))
        ).map((trace) => trace.id),
        recoveredDispatchIds: recoverableDispatches.map((item) => item.id),
      };
    },

    recoverInterruptedRun(runId, reason = "Baton 服务重启，未完成的本机执行已中断") {
      const plan = this.getRunRecoveryPlan(runId), current = getRun(runId);
      if (!plan.interruptedTraceIds.length && !plan.recoveredDispatchIds.length) {
        return { run: clone(current), ...plan };
      }
      return this.transaction(() => {
        for (const dispatchId of plan.recoveredDispatchIds) {
          const delivery = journal.get("dispatches", dispatchId);
          delivery.status = "queued";
          delivery.nextRetryAt = null;
          delivery.updatedAt = now();
        }
        for (const traceId of plan.interruptedTraceIds) {
          this.completeTrace(traceId, journal.get("traces",traceId)?.clarificationQuestionIds ? {} : { status: "failed", error: reason });
        }
        addEvent({
          type: "run.recovered",
          runId,
          message: current.status === "paused"
            ? "服务重启后已回收中断执行；任务保持暂停，仅独立答疑可以继续。"
            : "服务重启后已回收中断执行，保留历史 Trace 并重新排队未完成投递。",
          data: {
            interruptedTraceIds: plan.interruptedTraceIds,
            recoveredDispatchIds: plan.recoveredDispatchIds,
            status: current.status,
          },
        });
        return { run: clone(current), ...plan };
      });
    },

    failRun(runId, reason, phase = "workspace_preparation") {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (
          !current || !task || !["planning", "running", "review", "awaiting_human", "failed"].includes(current.status)
        ) throw new Error("只有活跃 Run 可以标记为失败");
        if (
          phase !== "runtime" &&
          (journal.select("traces", "runId", runId).some((trace) => trace.status === "running") ||
            journal.select("dispatches", "runId", runId).some((item) => item.status === "claimed"))
        ) throw new Error("存在活跃执行，不能标记 Run 失败");
        const firstFailure = current.status !== "failed";
        current.status = "failed";
        current.completedAt = now();
        current.failure = { phase, message: text(reason, "失败原因") };
        task.status = "blocked";
        task.updatedAt = now();
        const event = addEvent({ type: "run.failed", runId, message: current.failure.message, data: { phase } });
        if (firstFailure) {
          beginWait(runId, current.status, current.completedAt);
          notify({ id: event.id, type: event.type, runId, taskId: task.id, title: task.title });
        }
        return clone(current);
      });
    },

    retryFailedNode(runId, nodeId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || task.archivedAt || current.status !== "failed") {
          throw new Error("只能恢复未归档的失败 Run");
        }
        this.assertAutomationRunAvailable(runId);
        if (current.failure?.phase === "workspace_baseline_missing") {
          throw new Error("工作目录基线缺失，旧 Run 不能安全重试；请核对文件并在干净工作区新建 Task/Run");
        }
        assertNode(current, nodeId);
        const failures = failedBusinessTraces(runId),
          failedNodeIds = new Set(failures.map((trace) => trace.workflowNodeId));
        if (!failedNodeIds.has(nodeId)) throw new Error("所选职责没有可恢复的失败 Trace");
        const traceIds = failures.map((trace) => trace.id);
        return resumeFailedRun(current, task, nodeId, `manual-node-retry:${randomUUID()}`, {
          type: "run.retry_requested",
          message: "已请求所有仍失败的员工继续原投递，保留原会话和历史 Trace。",
          data: { workflowNodeId: nodeId, failedTraceIds: traceIds },
        }, this.enqueueDispatch.bind(this));
      });
    },

    retryFailedOrchestration(runId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || task.archivedAt || current.status !== "failed") {
          throw new Error("只能恢复未归档的失败 Run");
        }
        this.assertAutomationRunAvailable(runId);
        if (current.failure?.phase === "workspace_baseline_missing") {
          throw new Error("工作目录基线缺失，旧 Run 不能安全重试；请核对文件并在干净工作区新建 Task/Run");
        }
        const businessFailures = failedBusinessTraces(runId);
        if (businessFailures.length) throw new Error("存在失败的业务职责，请从该职责的恢复操作重新开始");
        const failures = recoverableFailedTraces(runId);
        const failedTraceIds = failures.map((trace) => trace.id);
        const nodeId = failures.at(-1)?.workflowNodeId || soleRunningNode(current) ||
          task.workflowSnapshot.nodes[0].id;
        assertNode(current, nodeId);
        return resumeFailedRun(current, task, nodeId, `manual-orchestration-retry:${randomUUID()}`, {
          type: "run.orchestration_retry_requested",
          message: "人类请求重新准备运行环境，继续原失败投递或待执行队列。",
          data: { failedTraceIds },
        }, this.enqueueDispatch.bind(this));
      });
    },

    pauseRun(runId, reason = "用户暂停") {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (!current || !["planning", "running", "awaiting_human", "review"].includes(current.status)) {
        throw new Error("只有活跃 Run 可以暂停");
      }
      current.pausedFromStatus = current.status;
      current.status = "paused";
      task.status = "paused";
      task.updatedAt = now();
      addEvent({
        type: "run.paused",
        runId,
        message: "Run 已暂停；当前本机角色执行已停止，历史 Trace 与产物保留。",
        data: { reason },
      });
      save();
      return clone(current);
    },
    // Explicit resume releases delayed business deliveries with a fresh allowance.
    resumeRun(runId) {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (!current || current.status !== "paused") throw new Error("只有已暂停 Run 可以继续");
      this.assertAutomationRunAvailable(runId);
      const restoredStatus = this.hasPendingHumanQuestion(runId)
        ? "awaiting_human"
        : ["awaiting_human", "review"].includes(current.pausedFromStatus)
        ? current.pausedFromStatus
        : "running";
      return this.transaction(() => {
        for (const item of journal.select("dispatches", "runId", runId)) {
          if (item.interactionOnly || !item.autoRetryCount || item.status !== "queued") continue;
          item.autoRetryCount = 0;
          item.nextRetryAt = null;
          item.updatedAt = now();
        }
        current.status = restoredStatus;
        task.status = restoredStatus;
        task.updatedAt = now();
        delete current.pausedFromStatus;
        delete current.idlePatrolStopped;
        if (restoredStatus === "awaiting_human") beginWait(runId, restoredStatus, task.updatedAt);
        addEvent({
          type: "run.resumed",
          runId,
          message: "Run 已继续；项目经理将依据当前状态决定后续角色协作。",
          data: {},
        });
        save();
        return clone(current);
      });
    },

    cancelRun(runId, reason) {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (
        !current || !task ||
        !["planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused", "failed"].includes(
          current.status,
        )
      ) return clone(current);
      const cancelledAt = now(), cancellationReason = text(reason, "终止原因"), cancelledDispatchIds = [];
      for (
        const item of journal.select("dispatches", "runId", runId).filter((item) =>
          !["done", "cancelled"].includes(item.status)
        )
      ) {
        item.status = "cancelled";
        item.nextRetryAt = null;
        item.updatedAt = cancelledAt;
        cancelledDispatchIds.push(item.id);
      }
      current.status = "cancelled";
      current.completedAt = cancelledAt;
      current.cancellationReason = cancellationReason;
      task.status = "cancelled";
      task.updatedAt = cancelledAt;
      addEvent({
        type: "run.cancelled",
        runId,
        actor: humanMember,
        message: "人类已终止 Run；未完成协作投递已取消，既有 Trace 与交付记录保留。",
        data: { reason: cancellationReason, cancelledDispatchIds },
      });
      save();
      return clone(current);
    },
  };
}
