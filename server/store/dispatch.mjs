import { nextProviderRetry, providerRetriesExhausted, providerRetryMessage } from "../provider-retry.mjs";
import { clone, humanMember, id, now, text } from "./shared.mjs";

// Queue, claim, retry and settle deliveries for a Run.
export function dispatchCommands(
  { addEvent, assertNode, dispatchView, getRun, getTask, getTrace, journal, runAgent, runAutoRetry, save, state },
) {
  function releaseStoppedRetry(run, delivery) {
    if (!delivery?.manualStopMessageId || delivery.status !== "cancelled" ||
        delivery.runId !== run.id || run.retryingDispatchId !== delivery.id) return false;
    delete run.retryingDispatchId;
    if (run.pendingRetryDispatchId === delivery.id) delete run.pendingRetryDispatchId;
    return true;
  }

  return {
    // The active dispatcher can wake on a deadline while other members are still working.
    nextProviderRetryAt(runId, after) {
      return runAutoRetry(getRun(runId), after)?.nextRetryAt || null;
    },

    listDispatches(runId) {
      return clone(journal.select("dispatches", "runId", runId).map(dispatchView));
    },

    enqueueManagerAssignments(runId, delivery, assignments) {
      return this.transaction(() => {
        const current = getRun(runId);
        if (delivery.recipientAgentId !== current.manager.id) throw new Error("只有当前经理可以派工");
        if (!Array.isArray(assignments) || !assignments.length) throw new Error("assignments 必须是非空派工数组");
        const recipients = new Set();
        for (const assignment of assignments) {
          if (
            !assignment || typeof assignment !== "object" || Array.isArray(assignment) ||
            Object.keys(assignment).some((key) => !["nextNodeId", "nextAgentId", "instruction"].includes(key))
          ) throw new Error("派工项仅接受 nextNodeId、nextAgentId、instruction");
          assertNode(current, assignment.nextNodeId);
          if (
            !runAgent(current, assignment.nextAgentId) || assignment.nextAgentId === current.manager.id ||
            recipients.has(assignment.nextAgentId)
          ) throw new Error("派工接收者必须是其他成员，且同批不能重复");
          text(assignment.instruction, "派工指令");
          recipients.add(assignment.nextAgentId);
        }
        if (assignments.length === 1) this.setCurrentFocus(runId, assignments[0].nextNodeId);
        return assignments.map((assignment, index) => {
          const dedupeKey = `assignment:${delivery.id}:${index}`;
          const existing = journal.select("dispatches", "runId", runId).find((item) => item.dedupeKey === dedupeKey);
          if (existing) return clone(existing);
          const message = this.addMessage({
            runId,
            workflowNodeId: assignment.nextNodeId,
            traceId: delivery.traceIds?.at(-1),
            sender: { type: "agent", id: current.manager.id, name: current.manager.name },
            recipientAgentId: assignment.nextAgentId,
            kind: "handoff",
            content: assignment.instruction,
          });
          return this.enqueueDispatch(runId, {
            recipientAgentId: assignment.nextAgentId,
            workflowNodeId: assignment.nextNodeId,
            purpose: "node",
            messageIds: [message.id],
            sourceMessageId: message.id,
            dedupeKey,
          });
        });
      });
    },

    listPatrolRunIds() {
      const candidates = new Map(
        ["planning", "running", "review"].flatMap((status) => journal.select("runs", "status", status)).map(
          (run) => [run.id, run],
        ),
      );
      for (const dispatch of journal.select("dispatches", "status", "queued")) {
        if (dispatch.interactionOnly) {
          const run = getRun(dispatch.runId);
          if (run && ["completed", "cancelled", "paused"].includes(run.status)) candidates.set(run.id, run);
        }
      }
      return [...candidates.values()].filter((run) => !getTask(run.taskId)?.archivedAt).map((run) => run.id);
    },

    hasRun(runId) {
      return Boolean(getRun(runId));
    },

    taskRunIds(taskId) {
      return journal.select("runs", "taskId", taskId, { idsOnly: true });
    },

    listRecoveryRunIds() {
      return [
        ...new Set([
          ...this.listPatrolRunIds(),
          ...journal.select("runs", "status", "awaiting_human", { idsOnly: true }),
          ...journal.select("traces", "status", "running").map((row) => row.runId),
          ...journal.select("dispatches", "status", "claimed").map((row) => row.runId),
        ]),
      ];
    },

    prepareRunPatrol(runId) {
      // Detection only reads metadata; clone/persist only when creating work.
      const current = getRun(runId);
      if (
        !current || getTask(current.taskId).archivedAt || current.status === "failed" ||
        this.hasPendingHumanQuestion(runId)
      ) return false;
      const deliveries = journal.select("dispatches", "runId", runId);
      if (
        deliveries.some((item) => item.status === "claimed") ||
        journal.select("traces", "runId", runId).some((trace) => trace.status === "running")
      ) return false;
      const active = ["planning", "running", "review"].includes(current.status);
      const queued = deliveries.filter((item) => item.status === "queued" && (active || item.interactionOnly));
      if (queued.length) return queued.some((item) => !item.nextRetryAt || Date.parse(item.nextRetryAt) <= Date.now());
      if (!active) return false;
      return this.transaction(() => {
        const lastTrace = journal.select("traces", "runId", runId).at(-1);
        this.enqueueDispatch(runId, {
          recipientAgentId: current.manager.id,
          workflowNodeId: current.currentFocus?.nodeId || getTask(current.taskId).workflowSnapshot.nodes[0].id,
          purpose: "manager",
          dedupeKey: "patrol:" + (lastTrace?.id || "initial"),
          coordinationFollowup: true,
          patrol: true,
        });
        addEvent({
          type: "run.manager_patrol",
          runId,
          message: "运行中暂无执行者，已触发经理继续推进。",
          data: { trigger: "idle", intervalMs: 10000 },
        });
        return true;
      });
    },

    initializeDispatches(runId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current.taskId);
        if (
          journal.select("dispatches", "runId", runId, { idsOnly: true }).length > 0 ||
          ["completed", "cancelled", "failed", "awaiting_acceptance"].includes(current.status)
        ) return;
        const nodeId = current.waitingNodeId || task.workflowSnapshot.nodes[0].id;
        const question = journal.select("messages", "runId", runId).filter((item) =>
          item.conversationId === current.waitingConversationId &&
          ["agent_consultation", "clarification_question"].includes(item.kind)
        ).at(-1);
        if (question) {
          const parent = this.enqueueDispatch(runId, {
            recipientAgentId: question.sender.id,
            workflowNodeId: nodeId,
            purpose: question.sender.id === current.manager.id ? "manager" : "node",
            messageIds: [question.id],
            dedupeKey: "legacy-wait:" + question.id,
          });
          const record = journal.get("dispatches", parent.id);
          record.status = "waiting";
          record.waitingMessageId = question.id;
          if (question.recipient.type === "agent") {
            this.enqueueDispatch(runId, {
              recipientAgentId: question.recipient.id,
              workflowNodeId: task.workflowSnapshot.nodes.find((node) =>
                task.nodeAssignments[node.id] === question.recipient.id
              )?.id || nodeId,
              purpose: "consultation",
              messageIds: [question.id],
              parentDispatchId: parent.id,
              dedupeKey: "question:" + question.id,
            });
          }
        } else {this.enqueueDispatch(runId, {
            recipientAgentId: current.manager.id,
            workflowNodeId: nodeId,
            purpose: "manager",
            messageIds: current.pendingMessageIds || [],
            dedupeKey: "initial-manager",
          });}
        this.syncWaiting(runId);
      });
    },

    getDispatch(dispatchId) {
      const item = journal.get("dispatches", dispatchId);
      if (!item) throw new Error("Dispatch 不存在");
      return clone(item);
    },

    enqueueDispatch(runId, input) {
      const current = getRun(runId);
      if (input.parentDispatchId && journal.get("dispatches", input.parentDispatchId)?.runId !== runId) {
        throw new Error("父投递不属于当前 Run");
      }
      const interactionOnly = input.purpose === "inquiry" ||
        Boolean(input.parentDispatchId && journal.get("dispatches", input.parentDispatchId)?.interactionOnly);
      // A peer already in flight may finish after another peer fails. Preserve
      // its trace-backed handoff, but claimDispatch keeps this work stopped.
      const source = input.sourceMessageId && journal.get("messages", input.sourceMessageId);
      const settlingTrace = source?.traceId && getTrace(source.traceId);
      const settling = settlingTrace?.runId === runId && ["running", "completed"].includes(settlingTrace.status);
      if (
        !current || getTask(current.taskId).archivedAt ||
        (current.status === "failed" && !settling ||
          ["completed", "cancelled"].includes(current.status) && !interactionOnly)
      ) throw new Error("Run 不接受新投递");
      if (!runAgent(current, input.recipientAgentId)) throw new Error("投递收件人必须是 Run 数字员工");
      assertNode(current, input.workflowNodeId);
      if (!["manager", "node", "consultation", "instruction", "delivery_review", "inquiry"].includes(input.purpose)) {
        throw new Error("投递用途无效");
      }
      if (input.sourceMessageId != null && journal.get("messages", input.sourceMessageId)?.runId !== runId) {
        throw new Error("投递来源消息不属于 Run");
      }
      const existing = input.dedupeKey &&
        journal.select("dispatches", "runId", runId).find((item) =>
          item.dedupeKey === input.dedupeKey || item.coalescedDedupeKeys?.includes(input.dedupeKey)
        );
      if (existing) return clone(existing);
      const messageIds = [...new Set(input.messageIds || [])];
      if (messageIds.some((value) => journal.get("messages", value)?.runId !== runId)) {
        throw new Error("投递消息不属于 Run");
      }
      // Only untouched report notifications at the same manager FIFO tail may
      // share a future invocation. Never amend an already claimed model input.
      const isReport = (item) => {
        const message = journal.get("messages", item.sourceMessageId);
        return item.recipientAgentId === current.manager.id && item.purpose === "manager" && !item.parentDispatchId &&
          !item.interactionOnly && !item.patrol && !item.deferredRevisit &&
          message?.runId === runId && message.kind === "handoff" && message.sender.type === "agent" &&
          message.sender.id !== current.manager.id && getTrace(message.traceId)?.agentId === message.sender.id;
      };
      const tail = journal.select("dispatches", "runId", runId).filter((item) =>
        item.recipientAgentId === input.recipientAgentId
      ).at(-1);
      if (
        messageIds.length === 1 && messageIds[0] === input.sourceMessageId && isReport(input) &&
        tail?.status === "queued" && tail.attempts === 0 && !tail.nextRetryAt && isReport(tail)
      ) {
        tail.messageIds = [...new Set([...tail.messageIds, ...messageIds])];
        tail.coalescedSourceMessageIds = [
          ...new Set([tail.sourceMessageId, ...(tail.coalescedSourceMessageIds || []), input.sourceMessageId]),
        ];
        tail.coalescedDedupeKeys = [
          ...new Set([...(tail.coalescedDedupeKeys || []), ...(input.dedupeKey ? [input.dedupeKey] : [])]),
        ];
        tail.updatedAt = now();
        addEvent({
          type: "dispatch.reports_coalesced",
          runId,
          message: "员工报告已合并到经理待处理投递。",
          data: { dispatchId: tail.id, messageIds },
        });
        save();
        return clone(tail);
      }
      const item = {
        id: id("dispatch"),
        runId,
        recipientAgentId: input.recipientAgentId,
        workflowNodeId: input.workflowNodeId,
        purpose: input.purpose,
        interactionOnly,
        messageIds,
        sourceMessageId: input.sourceMessageId || null,
        parentDispatchId: input.parentDispatchId || null,
        waitingMessageId: null,
        status: "queued",
        attempts: 0,
        autoRetryCount: 0,
        nextRetryAt: null,
        traceIds: [],
        dedupeKey: input.dedupeKey || null,
        ...(input.patrol ? { patrol: true } : {}),
        ...(input.coordinationFollowup ? { coordinationFollowup: true } : {}),
        ...(input.deferredRevisit ? { deferredRevisit: true } : {}),
        createdAt: now(),
        updatedAt: now(),
      };
      state.dispatches.push(item);
      save();
      return clone(item);
    },

    hasPendingHumanQuestion(runId) {
      return this.pendingQuestions(runId).some((item) => item.recipient.type === "human");
    },

    canExecuteDispatch(dispatchId) {
      const item = journal.get("dispatches", dispatchId), current = getRun(item?.runId);
      return Boolean(
        current && !getTask(current.taskId).archivedAt && item.status === "claimed" &&
          (["running", "review", "failed", "awaiting_human"].includes(current.status) || item.interactionOnly),
      );
    },

    stopTaskExecution(runId, traceId) {
      return this.transaction(() => {
        const trace = getTrace(traceId);
        if (!trace || trace.runId !== runId) throw Error("执行不属于当前任务");
        const delivery = journal.get("dispatches", trace.dispatchId);
        if (delivery?.traceIds.at(-1) !== traceId) throw Error("该执行已结束");
        if (delivery?.manualStopMessageId) return {traceId, messageId:delivery.manualStopMessageId, stopped:false};
        if (trace.status !== "running" || delivery?.status !== "claimed") throw Error("该执行已结束");
        const sender = {type:"agent", id:trace.agentId, name:trace.agentName || runAgent(getRun(runId),trace.agentId).name};
        const source = delivery.sourceMessageId && journal.get("messages",delivery.sourceMessageId);
        const content = "本次执行已手动终止。";
        delivery.status = "cancelled";
        delivery.nextRetryAt = null;
        delivery.updatedAt = now();
        this.completeTrace(traceId,{status:"cancelled", error:content});
        const waiting = delivery.parentDispatchId && journal.get("dispatches",delivery.parentDispatchId);
        const reply = waiting?.status === "waiting" && waiting.waitingMessageId === source?.id
          ? this.answerQuestion(runId,source.id,content,sender,traceId)
          : this.addMessage({runId,traceId,sender,workflowNodeId:trace.workflowNodeId,kind:"manual_stop",content,
              replyToMessageId:source?.id, recipientAgentId:source?.sender?.type === "agent" ? source.sender.id : null,
              recipientHuman:source?.sender?.type === "human" || (!source && getTask(getRun(runId).taskId).kind !== "automation")});
        delivery.manualStopMessageId = reply.id;
        const run = getRun(runId);
        releaseStoppedRetry(run, delivery);
        if (!delivery.interactionOnly && ["running", "review", "awaiting_human", "planning"].includes(run.status) &&
            !journal.select("dispatches", "runId", runId).some(item => item.status === "claimed") &&
            !journal.select("traces", "runId", runId).some(item => item.status === "running")) {
          this.pauseRun(runId, "最后一个执行已手动终止，等待新指令");
          run.idlePatrolStopped = true;
        }
        addEvent({type:"trace.cancelled",runId,actor:humanMember,message:content,data:{traceId,dispatchId:delivery.id,workflowNodeId:trace.workflowNodeId}});
        save();
        return {traceId,messageId:reply.id,stopped:true};
      });
    },

    cancelInquiries(runId) {
      if (!getRun(runId)) throw new Error("Run 不存在");
      for (
        const item of journal.select("dispatches", "runId", runId).filter((item) =>
          item.interactionOnly && !["done", "cancelled"].includes(item.status)
        )
      ) {
        item.status = "cancelled";
        item.nextRetryAt = null;
        item.updatedAt = now();
      }
      this.syncWaiting(runId);
      addEvent({
        type: "run.inquiries_cancelled",
        runId,
        actor: humanMember,
        message: "人类已停止本轮答疑；原任务状态不变。",
        data: {},
      });
      save();
    },

    claimDispatch(runId, finishingAgents = []) {
      const current = getRun(runId);
      if (!current || current.status === "failed" || getTask(current.taskId).archivedAt) return null;
      if (this.hasPendingHumanQuestion(runId)) return null;
      const deliveries = journal.select("dispatches", "runId", runId);
      const busy = new Set(deliveries.filter((item) => item.status === "claimed").map((item) => item.recipientAgentId));
      for (const agentId of finishingAgents) busy.add(agentId);
      // An interrupted older build may have persisted a manually stopped retry as the gate.
      if (current.retryingDispatchId && releaseStoppedRetry(current, journal.get("dispatches", current.retryingDispatchId))) save();
      const belongsToRetry = (item) => {
        if (!current.retryingDispatchId) return true;
        const seen = new Set();
        for (
          let parent = item;
          parent && !seen.has(parent.id);
          parent = journal.get("dispatches", parent.parentDispatchId)
        ) {
          if (parent.id === current.retryingDispatchId) return true;
          seen.add(parent.id);
        }
        return false;
      };
      const pendingWork = deliveries.some((item) =>
        !item.deferredRevisit && !["done", "cancelled"].includes(item.status)
      );
      const deferredReady = (item) => !item.deferredRevisit || !pendingWork || current.retryingDispatchId === item.id;
      const ready = (item) =>
        item.runId === runId && item.status === "queued" && !busy.has(item.recipientAgentId) &&
        belongsToRetry(item) &&
        deferredReady(item) &&
        (current.pendingRetryDispatchId === item.id || !deliveries.some((earlier) =>
          earlier.recipientAgentId === item.recipientAgentId && earlier.status === "queued" && deferredReady(earlier) &&
          belongsToRetry(earlier) &&
          (["planning", "running", "review"].includes(current.status) || earlier.interactionOnly) &&
          deliveries.indexOf(earlier) < deliveries.indexOf(item)
        )) &&
        (["planning", "running", "review"].includes(current.status) || item.interactionOnly) &&
        (!item.nextRetryAt || Date.parse(item.nextRetryAt) <= Date.now());
      const requested = journal.get("dispatches", current.pendingRetryDispatchId);
      const item = requested && ready(requested) ? requested : journal.select("dispatches", "runId", runId).find(ready);
      if (!item) return null;
      if (current.pendingRetryDispatchId === item.id) delete current.pendingRetryDispatchId;
      item.status = "claimed";
      item.nextRetryAt = null;
      item.attempts += 1;
      item.updatedAt = now();
      save();
      return clone(item);
    },

    attachDispatchTrace(dispatchId, traceId) {
      const item = journal.get("dispatches", dispatchId), trace = getTrace(traceId);
      if (
        !item || item.status !== "claimed" || trace?.runId !== item.runId || trace.agentId !== item.recipientAgentId
      ) throw new Error("投递与 Trace 不匹配");
      item.traceIds.push(traceId);
      trace.dispatchId = dispatchId;
      save();
    },
    // Spend the original delivery's allowance and preserve the member's received input.
    retryTransientDispatch(dispatchId, error, failure, delayMs) {
      const item = journal.get("dispatches", dispatchId);
      if (item?.status !== "claimed") return;
      const retry = nextProviderRetry(item.autoRetryCount, delayMs);
      if (!retry) return this.stopFailedDispatch(dispatchId, error, failure, true);
      item.autoRetryCount = retry.attempt;
      item.continueRequested = true;
      return this.retryDispatch(dispatchId, error, delayMs, failure, retry);
    },

    retryDispatch(dispatchId, error, delayMs = 300000, failure = null, autoRetry = null) {
      const item = journal.get("dispatches", dispatchId);
      if (!item || item.status !== "claimed") return;
      item.status = "queued";
      item.lastError = String(error);
      item.nextRetryAt = autoRetry?.nextRetryAt || new Date(Date.now() + delayMs).toISOString();
      item.updatedAt = now();
      if (failure) {
        item.lastErrorKind = failure.kind;
        item.lastErrorSignature = failure.signature;
        item.errorStreak = failure.streak || 1;
      } else if (item.lastErrorKind === "provider") delete item.lastErrorKind;
      addEvent({
        type: "dispatch.retry_scheduled",
        runId: item.runId,
        message: autoRetry ? providerRetryMessage(autoRetry) : "调用未完成，投递已保留并安排重试。",
        data: {
          dispatchId,
          nextRetryAt: item.nextRetryAt,
          error: item.lastError,
          ...(autoRetry && { autoRetry }),
          ...(failure && { failureKind: failure.kind, errorStreak: item.errorStreak }),
        },
      });
      save();
      return clone(item);
    },

    rejectDispatchRouting(dispatchId, traceId, reason) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId), trace = getTrace(traceId);
        if (item?.routingError?.traceId === traceId) return clone(item);
        if (!item || item.status !== "claimed" || trace?.dispatchId !== dispatchId || trace.status !== "running") {
          throw new Error("协调拒收必须关联当前执行的投递与 Trace");
        }
        const message = `协调指令未生效：${text(reason, "协调错误")}。本次没有建立派工、咨询或验收。`;
        item.routingError = { traceId, message };
        this.completeTrace(traceId, { status: "failed", error: message });
        const correctionScheduled = (item.routingCorrectionCount || 0) < 1;
        const failure = { kind: "routing", signature: "routing", streak: (item.routingCorrectionCount || 0) + 1 };
        if (correctionScheduled) {
          item.autoRetryCount = 0;
          item.routingCorrectionCount = 1;
          this.retryDispatch(dispatchId, message, 0, failure);
        } else this.stopFailedDispatch(dispatchId, message, failure);
        addEvent({
          type: "run.routing_incomplete",
          runId: item.runId,
          message,
          data: { auditVersion: 2, traceId, dispatchId, failureKind: "routing", correctionScheduled },
        });
        return clone(item);
      });
    },

    stopFailedDispatch(dispatchId, error, failure, exhausted = false) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId), current = item && getRun(item.runId);
        if (!item || item.status !== "claimed") throw new Error("投递未领取，不能停止失败重试");
        item.status = "cancelled";
        item.nextRetryAt = null;
        item.updatedAt = now();
        item.lastError = String(error);
        if (!exhausted && failure?.kind !== "session") item.autoRetryCount = 0;
        item.lastErrorKind = failure?.kind;
        item.lastErrorSignature = failure?.signature;
        item.errorStreak = failure?.streak || 1;
        addEvent({
          type: "dispatch.retry_stopped",
          runId: item.runId,
          message: exhausted ? providerRetriesExhausted : "自动重试已停止；请先排查原始错误，再由人类明确恢复。",
          data: {
            dispatchId,
            error: item.lastError,
            attempts: item.attempts,
            failureKind: failure?.kind,
            ...(exhausted && { autoRetryExhausted: true }),
          },
        });
        if (
          !item.interactionOnly &&
          ["planning", "running", "review", "awaiting_human", "failed"].includes(current.status)
        ) {
          delete current.retryingDispatchId;
          this.failRun(item.runId, item.lastError, "runtime");
          current.failure.dispatchId = item.id;
        }
        return clone(item);
      });
    },

    escalateFailedDispatch(dispatchId, { error, kind, signature, streak } = {}) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId), current = item && getRun(item.runId);
        if (!item || item.status !== "claimed" || !current) throw new Error("投递未领取，不能升级");
        if (!["node", "instruction"].includes(item.purpose)) throw new Error("只有业务投递可以升级经理处置");
        const kindLabel = kind === "workspace_artifact" ? "工作区/Artifact 校验" : "协议/结果校验";
        item.status = "cancelled";
        item.nextRetryAt = null;
        item.lastError = String(error);
        item.lastErrorKind = kind;
        item.lastErrorSignature = signature;
        item.errorStreak = streak || 1;
        item.escalatedAt = now();
        item.updatedAt = now();
        const note = this.addMessage({
          runId: item.runId,
          workflowNodeId: item.workflowNodeId,
          sender: { type: "system", id: "baton", name: "Baton" },
          recipientAgentId: current.manager.id,
          kind: "escalation",
          content:
            `自动升级：投递 ${dispatchId}（职责 ${item.workflowNodeId} → 成员 ${item.recipientAgentId}）连续两次遭确定性拒收，最近一次是${kindLabel}错误；自动重试已停止，原投递作为事实保留为已终止。` +
            `失败摘要：${item.lastError}。请先安排团队成员做具体修复（例如由责任成员清理其引入的受限文件/符号链接、修正交付路径或结果格式），` +
            "并核对修复后的真实 Artifact；只有确需产品取舍、额外权限或团队无法取得的外部事实时才询问人类。无法修复时在协作记录中明确阻塞原因；失败 Trace 与投递历史均未改写。",
        });
        this.enqueueDispatch(item.runId, {
          recipientAgentId: current.manager.id,
          workflowNodeId: item.workflowNodeId,
          purpose: "manager",
          messageIds: [note.id],
          sourceMessageId: note.id,
          dedupeKey: "escalate:" + dispatchId,
        });
        addEvent({
          type: "dispatch.escalated",
          runId: item.runId,
          message: `连续两次确定性拒收，最近一次为${kindLabel}错误；已停止重试并升级项目经理处置。`,
          data: {
            dispatchId,
            failureKind: kind,
            attempts: item.attempts,
            errorStreak: item.errorStreak,
            error: item.lastError,
          },
        });
        return clone(item);
      });
    },

    retryScheduledDispatches(runId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || task.archivedAt) throw new Error("Run 不存在或任务已归档");
        const retries = journal.select("dispatches", "runId", runId).filter((item) =>
          item.status === "queued" && item.nextRetryAt &&
          (["planning", "running", "review"].includes(current.status) || item.interactionOnly)
        );
        if (!retries.length) throw new Error("当前没有等待退避的可重试调用");
        const dispatchIds = retries.map((item) => item.id);
        for (const item of retries) {
          item.autoRetryCount = 0;
          item.nextRetryAt = null;
          item.updatedAt = now();
        }
        addEvent({
          type: "dispatch.retry_requested",
          runId,
          actor: humanMember,
          message: `人类请求立即重试 ${retries.length} 个等待退避的调用；失败 Trace 与原投递已保留。`,
          data: { dispatchIds },
        });
        return { run: clone(current), dispatchIds };
      });
    },

    completeDispatch(dispatchId) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId);
        if (!item || item.status !== "claimed") throw new Error("投递未领取，不能确认");
        item.status = "done";
        item.autoRetryCount = 0;
        item.updatedAt = now();
        item.nextRetryAt = null;
        delete item.continueRequested;
        delete item.routingError;
        delete item.routingCorrectionCount;
        save();
        const current = getRun(item.runId);
        if (current.retryingDispatchId === item.id) {
          delete current.retryingDispatchId;
          const other = journal.select("dispatches", "runId", item.runId).find((value) =>
            value.status === "cancelled" && value.lastError && !value.interactionOnly && !value.escalatedAt &&
            getTrace(value.traceIds.at(-1))?.status === "failed"
          );
          if (other) {
            this.failRun(item.runId, other.lastError, "runtime");
            current.failure.dispatchId = other.id;
          }
          save();
        }
      });
    },
  };
}
