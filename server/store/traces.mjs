import { clone, id, now, text } from "./shared.mjs";

// Record the focus, inputs, outputs and results of each execution trace.
export function traceCommands({ addEvent, assertNode, getRun, getTask, getTrace, journal, persistence, runAgent, currentRunAgent, save, state }) {
  return {
    collaborationCandidates(runId) {
      const current = getRun(runId);
      return clone(getTask(current.taskId).workflowSnapshot.nodes);
    },

    canUpdateWorkflowNode(runId, taskId, agentId, traceId) {
      const run = getRun(runId), trace = getTrace(traceId);
      return Boolean(run && run.taskId === taskId && run.manager?.id === agentId &&
        !run.removedParticipantIds?.includes(agentId) && !getTask(taskId)?.archivedAt &&
        ['running', 'planning', 'review'].includes(run.status) &&
        trace?.runId === runId && trace.agentId === agentId && trace.status === 'running');
    },

    updateWorkflowNode(runId, taskId, agentId, traceId, args) {
      if (!this.canUpdateWorkflowNode(runId, taskId, agentId, traceId))
        throw Error('当前入口仅允许执行中的任务负责人更新节点');
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(k => !['nodeId', 'reason'].includes(k)) ||
          typeof args.nodeId !== 'string' || !args.nodeId.trim() ||
          ('reason' in args && (typeof args.reason !== 'string' || !args.reason.trim() || args.reason.length > 500)))
        throw Error('当前入口只接受 nodeId 和可选的 reason（1–500 字）');
      const run = getRun(runId);
      if (!getTask(taskId).workflowSnapshot.nodes.some(node => node.id === args.nodeId))
        throw Error('当前入口的工作流节点不存在，请用 current_task 查看 nodes');
      return this.transaction(() => {
        const previousNodeId = run.currentFocus?.nodeId ?? null;
        const focus = this.setCurrentFocus(runId, args.nodeId, args.reason);
        addEvent({ type: 'workflow.focus_changed', runId, actor: { type: 'agent', id: agentId, name: run.manager.name },
          message: '负责人更新了当前工作流节点', data: { traceId, previousNodeId, workflowNodeId: focus.nodeId } });
        return { focus };
      });
    },

    setCurrentFocus(runId, nodeId, reason = "负责人更新了当前工作流节点") {
      const current = getRun(runId);
      assertNode(current, nodeId);
      current.currentFocus = { nodeId, reason: text(reason, "当前工作重心说明"), updatedAt: now() };
      save();
      return clone(current.currentFocus);
    },

    createTrace(runId, input = {}) {
      const current = getRun(runId);
      assertNode(current, input.workflowNodeId);
      const member = currentRunAgent(current, input.agentId);
      if (!member) throw new Error("Trace Agent 不属于 Run");
      const item = {
        id: id("trace"),
        inputMessageId: id("input"),
        runId,
        workflowNodeId: input.workflowNodeId,
        agentId: input.agentId,
        agentName: member.name,
        type: input.type || "node",
        status: "running",
        startedAt: now(),
        endedAt: null,
        tracePath: `runs/${runId}/traces/`,
        inputArtifactIds: [],
        outputArtifactIds: [],
        promptRef: null,
        error: null,
      };
      state.traces.push(item);
      save();
      return clone(item);
    },

    completeTrace(traceId, patch = {}) {
      const current = getTrace(traceId);
      if (!current) throw new Error("Trace 不存在");
      current.status = patch.status || "completed";
      current.endedAt = now();
      current.tracePath = patch.tracePath || `runs/${current.runId}/traces/${current.id}/events.ndjson`;
      current.error = patch.error || null;
      save();
      return clone(current);
    },

    attachTracePrompt(traceId, reference = {}) {
      const current = getTrace(traceId);
      if (!current) throw new Error("Trace 不存在");
      if (
        current.promptRef ||
        reference.storagePath !== `runs/${current.runId}/traces/${current.id}/prompt-snapshot.json` ||
        !/^[0-9a-f]{64}$/.test(reference.sha256 || "") || !Number.isInteger(reference.bytes) || reference.bytes < 1 ||
        reference.bytes > 300000
      ) throw new Error("提示词快照关联无效");
      current.promptRef = { storagePath: reference.storagePath, bytes: reference.bytes, sha256: reference.sha256 };
      save();
      return clone(current);
    },

    getTracePromptReference(runId, traceId) {
      const trace = getTrace(traceId);
      const reference = trace?.promptRef;
      if (!getRun(runId) || !trace || trace.runId !== runId || !reference) {
        throw new Error("提示词快照不存在或当时未保存");
      }
      if (
        reference.storagePath !== `runs/${runId}/traces/${trace.id}/prompt-snapshot.json` ||
        !/^[0-9a-f]{64}$/.test(reference.sha256 || "") || !Number.isInteger(reference.bytes) || reference.bytes < 1 ||
        reference.bytes > 300000
      ) throw new Error("提示词快照关联无效");
      return clone(reference);
    },

    acceptNodeResult(runId, nodeId, traceId, output, inputs = []) {
      if (["defects", "resolvesDefectIds", "verifiedDefectIds"].some((key) => Object.hasOwn(output, key))) {
        throw new Error(
          "已移除独立问题清单字段；请在 summary 中说明问题与处理结果，并通过 handoff 或 consultation 交接",
        );
      }
      const current = getRun(runId), currentTrace = getTrace(traceId);
      assertNode(current, nodeId);
      if (
        !currentTrace || currentTrace.runId !== runId || currentTrace.workflowNodeId !== nodeId ||
        currentTrace.status !== "running"
      ) throw new Error("Trace 不属于当前节点或不可验收");
      const versions = new Map();
      // Include receipts staged by earlier calls in this transaction.
      if (inputs.length) for (const key of journal.changes.get("artifacts") || []) {
        const pending = journal.get("artifacts", key);
        if (pending?.runId === runId) versions.set(pending.name, Math.max(versions.get(pending.name) || 0, pending.version));
      }
      for (const input of inputs) {
        const version = 1 + (versions.get(input.name) ?? persistence.latestArtifactVersion(runId, input.name));
        versions.set(input.name, version);
        const item = {
          id: id("artifact"),
          runId,
          taskId: current.taskId,
          traceId,
          ownerAgentId: currentTrace.agentId,
          name: input.name,
          category: input.name.startsWith("repos/") ? "code" : "document",
          mediaType: input.mediaType || "application/octet-stream",
          storagePath: input.storagePath,
          sourcePath: input.sourcePath || null,
          sha256: input.sha256,
          bytes: input.bytes,
          deleted: Boolean(input.deleted),
          version,
          createdAt: now(),
        };
        state.artifacts.push(item);
        currentTrace.outputArtifactIds.push(item.id);
      }
      for (const input of (Array.isArray(output.decisions) ? output.decisions : [])) {
        if (input?.summary) {
          state.decisions.push({
            id: id("decision"),
            runId,
            traceId,
            summary: input.summary,
            impact: input.impact || "clarification",
            affectedNodeIds: input.affectedNodeIds || [],
            rationale: input.rationale || "",
            status: "confirmed",
            createdAt: now(),
            confirmedAt: now(),
          });
        }
      }
      save();
      return clone(currentTrace);
    },

    failNode(runId, nodeId, traceId, error) {
      const current = getRun(runId);
      assertNode(current, nodeId);
      this.completeTrace(traceId, { status: "failed", error });
      save();
    },
  };
}
