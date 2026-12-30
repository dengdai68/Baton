import { prepareHandover, switchedProvider } from './runtime-handover.mjs';
import { executionBudget } from "./execution-budget.mjs";
import { withWorkspaceHooks, flushWorkspaceScan } from './workspace-hooks.mjs';
import { join, resolve, dirname } from "node:path";
import { withHistoryTools } from "./history/bridge.mjs";
import { desktopServiceStoragePaths } from "./data-home.mjs";
import { createRunFiles } from "./run-files.mjs";
import { runRuntime, retryableRuntimeFailure, promptSnapshot, RuntimeCancelledError, RuntimeSessionMissingError, runtimeFailureDetail, separateRuntimeSession } from "./runtime/local-cli.mjs";
import { diagnostic, withDiagnosticContext } from "./diagnostics.mjs";
import { terminateExecution, registerExecution } from "./runtime/registry.mjs";
import { mentionedEmployees, taskMessageWindow, taskPrompt } from "./prompts.mjs";

export function readNodeResult(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) value = { summary: String(value ?? "") };
  const output = { ...value, kind: "node_result", summary: typeof value.summary === "string" ? value.summary : value.consultation ? "" : JSON.stringify(value) };
  for (const field of ["artifacts", "decisions"]) output[field] = Array.isArray(value[field]) ? value[field] : [];
  output.consultation = value.consultation && typeof value.consultation === "object" ? value.consultation : null;
  output.managerDecision = value.managerDecision && typeof value.managerDecision === "object" ? value.managerDecision : null;
  output.deliveryReview = value.deliveryReview && typeof value.deliveryReview === "object" ? value.deliveryReview : null;
  return output;
}
// The bridge supplies task state actions. Resolve final-text mentions separately against the live roster.
export function parseEmployeeResponse(value, action) {
  const summary = String(value ?? "").trim();
  if (!summary) throw Error("员工回复为空");
  const output = readNodeResult({summary, decisions:action?.decisions});
  switch (action?.action) {
    case "wait": output.managerDecision = {wait:true}; break;
    case "submit": output.managerDecision = {nextNodeId:null, nextAgentId:null}; break;
    case "fail": output.automationFailure = action.reason; break;
  }
  return output;
}

function nodeInfo(task, nodeId) { return task.workflowSnapshot.nodes.find((node) => node.id === nodeId); }

// Keep redacted original wording separate from automatic retry eligibility.
class RuntimeInvocationError extends Error {
  constructor(error, input, transient = false) {
    super(runtimeFailureDetail(error, [input.systemPrompt, input.prompt].filter(Boolean).join('\n')));
    this.name = "RuntimeInvocationError";
    this.transient = transient;
    this.code = error?.code;
  }
}
class RoutingError extends Error {
  constructor(error) { super(error.message); this.name = 'RoutingError'; }
}
function applyRouting(command) {
  try { return command(); }
  catch (error) { throw new RoutingError(error); }
}
export function failureKindOf(error) {
  if (error instanceof RuntimeInvocationError) return "provider";
  if (error instanceof RuntimeSessionMissingError) return "session";
  return "execution";
}
export function failureSignature(kind, message) {
  const line = String(message || "").split("\n")[0].slice(0, 240);
  return `${kind}:${line.replace(/(?:\/[\w.@+-]+)+\/?/g, "<path>").replace(/\b[a-z]+_[a-z0-9]+_[a-z0-9]+\b/gi, "<id>").replace(/\b[0-9a-f]{8,64}\b/gi, "<hex>").replace(/\d+/g, "<n>")}`;
}
// Only failures thrown by the provider itself can consume the automatic retry budget.
async function callProvider(store, agent, input, invoke) {
  store.assertRuntimeEnabled(agent.runtime);
  const configuredEnvironment = store.runtimeEnvironment(agent.runtime.profileId || `runtime_${agent.runtime.provider}`, agent.sourceAgentId || agent.id);
  try { return await invoke({ ...input, configuredEnvironment }); }
  catch (error) {
    if (error instanceof RuntimeCancelledError || error instanceof RuntimeSessionMissingError || error.name === 'AbortError') throw error;
    throw new RuntimeInvocationError(error, input, retryableRuntimeFailure(error));
  }
}

async function invokeRuntime(store, agent, input, files, invoke) {
  const provider = prepared => callProvider(store, agent, prepared, invoke);
  try {
    const task = { ...store.getRunTask(input.runId), runId:input.runId };
    return await withDiagnosticContext({ traceId:input.traceId }, () => withWorkspaceHooks(files, task, input, prepared => withHistoryTools(store, agent, {...prepared, taskId:task.id}, provider, files)));
  } catch (error) {
    if (error instanceof RuntimeCancelledError || error instanceof RuntimeSessionMissingError || error.name === 'AbortError') throw error;
    diagnostic("task.runtime_error", { error });
    if (error instanceof RuntimeInvocationError) throw error;
    throw new RuntimeInvocationError(error, input);
  }
}
function traceFailureSummary(error) {
  if (error instanceof RuntimeInvocationError || error instanceof RuntimeSessionMissingError || error instanceof RuntimeCancelledError) return error.message || "本机执行未完成。";
  return error?.message || "本次执行未完成，已保留投递重试。";
}
async function capture(files, runId, traceId, workspacePath, before, output, node, purpose) {
  await files.writeInternalTraceFile(runId, traceId, "accepted-node-result.json", JSON.stringify(output, null, 2));
  let changed;
  try { changed = await files.captureWorkspaceChanges({ runId, traceId, workspacePath, before }); }
  catch (error) {
    diagnostic("task.artifact_recording_failed", { error, traceId });
    return [];
  }
  return changed.artifacts;
}

function acceptedWorkspaceBaseline(initial, artifacts) {
  const entries = new Map(initial);
  for (const artifact of artifacts) {
    if (!artifact.name) continue;
    if (artifact.deleted) entries.delete(artifact.name);
    else entries.set(artifact.name, { hash: artifact.sha256, bytes: artifact.bytes });
  }
  Object.defineProperty(entries, "restrictedEntries", { value: initial.restrictedEntries });
  return entries;
}

function managerDispatch(store, runId, dedupeKey, messageIds = [], sourceMessageId = null) {
  const run = store.getRun(runId), task = store.getRunTask(runId);
  return store.enqueueDispatch(runId, { recipientAgentId: run.manager.id, workflowNodeId: task.workflowSnapshot.nodes[0].id, purpose: "manager", dedupeKey, messageIds, sourceMessageId, coordinationFollowup: true, deferredRevisit: dedupeKey.startsWith("redispatch:") });
}

// Apply a manager decision atomically without blocking independent recipients.
export function scheduleManagerFollowup(store, runId, delivery, decision, sourceMessageId = null) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) throw new Error('managerDecision 必须是协调对象');
  if (Object.hasOwn(decision, 'assignments')) {
    if (Object.keys(decision).some(key => !['assignments', 'rationale'].includes(key))) throw new Error('assignments 不能与其他协调决定混用');
    const deliveries = store.enqueueManagerAssignments(runId, delivery, decision.assignments);
    return { scheduled: 'assignments', dispatchIds: deliveries.map(item => item.id) };
  }
  if (Object.hasOwn(decision, 'wait')) {
    if (decision.wait !== true || Object.keys(decision).some(key => !['wait', 'rationale'].includes(key))) throw new Error('等待决定仅接受 wait=true、rationale');
    if (!store.listDispatches(runId).some(item => item.id !== delivery.id && !['done', 'cancelled'].includes(item.status))) throw new Error('没有未完成工作可等待，请明确派工或提交验收');
    return { scheduled: 'waiting' };
  }
  if (Object.keys(decision).some(key => !['nextNodeId', 'nextAgentId', 'instruction', 'rationale'].includes(key))) throw new Error('managerDecision 仅接受 nextNodeId、nextAgentId、instruction、rationale，或 assignments / wait；点名请用 <mention:员工ID/>');
  const next = decision.nextNodeId;
  if (next !== null) {
    const source = sourceMessageId ? store.getRunMessage(runId, sourceMessageId) : null;
    if (sourceMessageId && !source) throw new Error('投递来源消息不属于 Run');
    const instruction = Object.hasOwn(decision, 'instruction') ? decision.instruction : source?.content || decision.rationale || '请完成本次节点职责并向经理交接';
    const deliveries = store.enqueueManagerAssignments(runId, delivery, [{ nextNodeId: next, nextAgentId: decision.nextAgentId, instruction }]);
    return { scheduled: "handoff", dispatchIds: deliveries.map(item => item.id) };
  }
  if (decision.nextAgentId != null || Object.hasOwn(decision, 'instruction')) throw new Error('提交验收时 nextAgentId 必须为 null 或省略，不能同时包含派工 instruction');
  store.requestHumanAcceptance(runId, { traceId: delivery.traceIds?.at(-1) || null, summary: decision.rationale || "项目经理已提交人类验收。" });
  return { scheduled: "acceptance" };
}

function acceptDelivery(store, delivery, trace, agent, output, artifacts) {
  const runId = delivery.runId, run = store.getRun(runId);
  if (!store.canExecuteDispatch(delivery.id)) throw new RuntimeCancelledError("当前投递已停止");
  if (store.getDispatch(delivery.id).traceIds.at(-1) !== trace.id) throw new RuntimeCancelledError("投递已切换到其他执行");
  if (output.automationFailure) throw new Error(output.automationFailure);
  const sender = { type: "agent", id: agent.id, name: agent.name };
  store.acceptNodeResult(runId, delivery.workflowNodeId, trace.id, output, artifacts);
  const content = output.summary || "本轮工作已返回。";
  if (['node','instruction'].includes(delivery.purpose)) {
    store.addEvent({ type: "trace.accepted", runId, actor: sender, message: "已记录员工交接。", data: { traceId: trace.id, workflowNodeId: delivery.workflowNodeId } });
  }
  if (output.mentionAgentIds) {
    applyRouting(() => store.sendMemberMessage(delivery, sender, trace.id, content, output.mentionAgentIds));
    store.completeTrace(trace.id);
    store.syncWaiting(runId);
    return;
  }
  let resultMessage;
  if (delivery.purpose === "inquiry") {
    store.addMessage({ runId, traceId: trace.id, sender, recipientHuman: store.getRunMessage(runId, delivery.messageIds[0])?.sender.type === "human", replyToMessageId: delivery.messageIds[0], kind: "inquiry_answer", content });
  } else if (delivery.purpose === "consultation") {
    const parent = store.getDispatch(delivery.parentDispatchId);
    store.answerQuestion(runId, parent.waitingMessageId, content, sender, trace.id);
  } else {
    const assignments = output.managerDecision?.assignments;
    const directedContent = assignments?.length === 1 && assignments[0].instruction;
    // A single dispatch already records its directed instruction. Keep a
    // distinct summary, but don't broadcast that same instruction a second time.
    if (directedContent !== content) resultMessage = store.addMessage({ runId, workflowNodeId: delivery.workflowNodeId, traceId: trace.id, sender, kind: ["manager", "delivery_review"].includes(delivery.purpose) ? "manager_decision" : "handoff", content });
  }
  store.completeTrace(trace.id); store.completeDispatch(delivery.id);
  if (["manager", "delivery_review"].includes(delivery.purpose)) {
    const decision = output.managerDecision;
    try {
      if (!decision) throw new Error("经理本轮未登记协调动作。请在最终正文用 <mention:员工ID/> 点名派工，或用 baton_team.coordinate 等待、提交验收，然后直接回复正文。");
      scheduleManagerFollowup(store, runId, { ...delivery, traceIds: [trace.id] }, decision, resultMessage?.id);
    } catch (error) {
      if (error.code !== 'COORDINATION_PENDING') throw new RoutingError(error);
      // A valid terminal decision may race a peer's still-unconsumed report.
      // Wait behind that work; do not consume a protocol correction or block
      // the report with a requeued manager at the head of its own FIFO.
      managerDispatch(store, runId, 'redispatch:' + delivery.id, [], resultMessage?.id);
      store.addEvent({ type: 'run.acceptance_deferred', runId, actor: sender, message: error.message, data: { traceId: trace.id, dispatchId: delivery.id } });
    }
  } else if (!["consultation", "inquiry"].includes(delivery.purpose)) {
    const source = store.getRunMessage(runId, delivery.sourceMessageId);
    const resumedMember = delivery.purpose === 'instruction' && source?.kind === 'inquiry' && source.sender.type === 'human';
    if (resumedMember) {
      store.enqueueDispatch(runId, { recipientAgentId: run.manager.id, workflowNodeId: delivery.workflowNodeId, purpose: "manager", messageIds: resultMessage ? [resultMessage.id] : [], sourceMessageId: resultMessage?.id, dedupeKey: "delivery:" + delivery.id, coordinationFollowup: true });
    }
  }
  store.syncWaiting(runId);
}

async function invokeDispatch(store, files, delivery, runBaseline, invoke, autoRetryDelayMs) {
  const runId = delivery.runId, run = store.getRun(runId), task = store.getRunTask(runId);
  const agent = store.getRunAgent(runId, delivery.recipientAgentId), node = nodeInfo(task, delivery.workflowNodeId);
  const roster = run.participants.filter(member => !(run.removedParticipantIds || []).includes(member.id)).map(member => {
    const {id, type, name, description, capabilities} = member.type === "agent" ? store.getRunAgent(runId, member.id) : member;
    return {id, type, name, description, capabilities, taskRole: id === run.manager.id ? "manager" : type === "agent" ? "member" : "human"};
  });
  const trace = store.createTrace(runId, { workflowNodeId: node.id, agentId: agent.id, type: delivery.purpose });
  store.attachDispatchTrace(delivery.id, trace.id);
  const controller=new AbortController();let release, output, artifacts;

  let clarificationRequested = false, clarificationDeadline, before, acknowledgeInput = () => {};
  const savedQuestions = () => store.getRunTrace(runId, trace.id).clarificationQuestionIds;
  const settleClarification = async ids => {
    acknowledgeInput();
    const result = {kind:"clarification_wait", questionIds:ids};
    let snapshots;
    try { snapshots = await capture(files,runId,trace.id,task.workspacePath,before,result,node,delivery.purpose); }
    catch (error) { diagnostic("task.clarification_evidence_failed", {error,traceId:trace.id}); }
    store.transaction(() => {
      if (store.getRunTrace(runId,trace.id).status !== "running") return;
      if (snapshots?.length) store.acceptNodeResult(runId,node.id,trace.id,result,snapshots);
      store.completeTrace(trace.id);
    });
  };
  const unregister=registerExecution(`${trace.id}:admission`,{terminate:reason=>controller.abort(new RuntimeCancelledError(reason))},runId);
  try {
    release=await executionBudget(store).acquire({owner:runId,provider:agent.runtime.provider,signal:controller.signal,onWaiting:()=>store.addEvent({type:'runtime.event',runId,actor:{type:'agent',id:agent.id,name:agent.name},message:'等待实例执行资源',data:{auditVersion:2,traceId:trace.id,presentation:'system',providerEventType:'resource.waiting'}})});
    unregister();
    if(!store.canExecuteDispatch(delivery.id))throw new RuntimeCancelledError('执行等待已取消');
    const directory = await files.prepareTrace(runId, trace.id);
    const finalPath = await files.writeInternalTraceFile(runId, trace.id, "provider-final.json", "");
    const workspace = store.getRunExecutionContext(runId, { forPrompt: true });
    before = ["node", "instruction"].includes(delivery.purpose)
      ? acceptedWorkspaceBaseline(runBaseline, workspace.artifacts)
      : await files.snapshotWorkspace(task.workspacePath, { excludeRunFiles: true }).catch(() => new Map());
    // Public collaboration is shared; private native conversations stay isolated.
    // A member keeps one cwd/session even when answering another node's question.
    const cwd = task.repositoryMode === "agent" ? (task.repositoryBindings[agent.id] ? resolve(task.workspacePath, task.repositoryBindings[agent.id].path) : task.workspacePath) : task.workspacePath;
    if (!store.canExecuteDispatch(delivery.id)) return;
    const session = store.prepareMemberSession(delivery.id, trace.id, cwd, agent.runtime);
    const inputThroughMessageId = store.latestRunMessageId(runId);
    const {messages,hasEarlierUnread} = taskMessageWindow(store.memberInputMessages(delivery.id, { includeCurrent: true }),delivery);
    const records = switchedProvider(session, agent.runtime) ? store.runHandoverRecords(runId) : null;
    for (const record of records || []) for (const file of record.attachments || []) file.path = files.runAttachmentPath(runId, file);
    for (const message of messages) for (const attachment of message.attachments || []) {
      await files.readRunAttachment(runId, attachment);
      attachment.path = files.runAttachmentPath(runId, attachment);
    }
    let input, instructionsSha, inputAcknowledged = false, inputProgress = false, nativeSessionConfirmed = agent.runtime.provider === 'claude-code' || session.resume;
    acknowledgeInput = () => {
      if (!inputAcknowledged) {
        store.confirmMemberInput(trace.id, inputThroughMessageId, input.inputContext, messages.map(item => item.id), instructionsSha);
        inputAcknowledged = true;
      }
    };
    const onEvent = async (event) => {
      const { sessionId, auditEvent, content } = separateRuntimeSession(event);
      // A receipt needs both new model progress and a resumable native session.
      // Kimi confirms its ID only at the terminal hint; an earlier failure must
      // leave the full assignment available for a fresh, unconfirmed session.
      if (agent.runtime.provider !== 'claude-code' && auditEvent.providerEventType === 'thread.started' && sessionId) { store.bindProviderSession(trace.id, sessionId); nativeSessionConfirmed = true; }
      if (content && ['output','thinking','tool','tool_result'].includes(auditEvent.data?.presentation) && ['text', 'thinking', 'input', 'output'].some(key => content.fields?.[key]?.text)) inputProgress = true;
      if (inputProgress && nativeSessionConfirmed) acknowledgeInput();
      if (content) auditEvent.data.contentRef = await files.writeConsoleContent(runId, trace.id, content);
      await files.appendTrace(runId, trace.id, { occurredAt: new Date().toISOString(), runId, traceId: trace.id, workflowNodeId: node.id, agentId: agent.id, provider: agent.runtime.provider, type: auditEvent.providerEventType, message: auditEvent.message, data: auditEvent.data });
      store.addEvent({ type: "runtime.event", runId, actor: { type: "agent", id: agent.id, name: agent.name }, message: auditEvent.message, data: { traceId: trace.id, workflowNodeId: node.id, providerEventType: auditEvent.providerEventType, ...auditEvent.data } }, auditEvent.data.batonTrace.ref.id);
    };
    const effectiveNode = delivery.purpose === "node" && task.repositoryMode === "agent" ? { ...node, repositoryPath: task.repositoryBindings?.[agent.id]?.path || null } : node;
    const workflowContext = agent.id === run.manager.id ? await files.writeWorkflowContext(runId, trace.id, task.workflowSnapshot) : null;
    const { history, onUsage } = await prepareHandover(records, {
      runtime: agent.runtime, runId, executionKey: trace.id, canStart: () => store.canExecuteDispatch(delivery.id),
      onUsage: (usage, cumulative) => store.recordTraceUsage(trace.id, usage, cumulative),
      invoke: input => callProvider(store, agent, input, invoke),
    });
    const taskFiles = (task.attachments || []).map(file => ({ ...file, path: files.taskAttachmentPath(file) }));
    if (!session.inputContext) for (const file of task.attachments || []) await files.validateAttachment('tasks', task.id, file);
    input = taskPrompt({ hasEarlierUnread, history, task: {...task, attachments: taskFiles}, run, node: effectiveNode, trace, agent, directory, cwd, messages, roster, delivery, session, workflowContext, materialDirectory: files.taskInputDirectory(runId) });
    await files.writeTaskInputMaterials(runId, input.materials);
    const onPrompt = async value => {
      instructionsSha = value.instructionsSha;
      try { store.attachTracePrompt(trace.id, await files.writePromptSnapshot(runId, trace.id, promptSnapshot(value))); }
      catch (error) { diagnostic("task.prompt_snapshot_failed", { error, runId, traceId: trace.id }); }
    };
    const contextDirectories=[...new Set([...taskFiles.map(file=>dirname(file.path)), ...messages.flatMap(message=>(message.attachments || []).map(file=>dirname(file.path))), ...input.materials.map(file=>dirname(file.path)), ...(workflowContext ? [dirname(workflowContext.path)] : [])])];
    const runtimeResult = await invokeRuntime(store, agent, {
      onUsage,
      onClarificationSaved: () => clarificationRequested,
      onClarification: () => {
        clarificationRequested = true;
        // Give the native runtime time to persist its tool receipt and exit normally.
        // Only the exact existing execution is eligible for the bounded fallback.
        clarificationDeadline = setTimeout(() => terminateExecution(trace.id,"用户澄清已登记"), 5000);
        clarificationDeadline.unref();
      },
      ...input, contextDirectories, onPrompt, traceId: trace.id, dispatchId: delivery.id, session, executionKey: trace.id, runtimeMemberId: agent.id,
      canStart: () => store.canExecuteDispatch(delivery.id), runtime: agent.runtime, workspacePath: cwd, deliveryDirectory: task.workspacePath, traceDirectory: directory, finalPath, runId, onEvent,
    }, files, invoke);
    if (savedQuestions()) { await settleClarification(savedQuestions()); return; }
    if (!store.canExecuteDispatch(delivery.id)) return;
    acknowledgeInput();
    output = parseEmployeeResponse(runtimeResult.finalText, runtimeResult.registeredAction);
    if (delivery.purpose === 'inquiry') delivery = store.getDispatch(delivery.id);
    const acceptanceInquiry = delivery.purpose === 'inquiry' && store.getRun(runId).status === 'awaiting_acceptance';
    if ((!delivery.interactionOnly || acceptanceInquiry) && !output.automationFailure) {
      const ids = mentionedEmployees(output.summary,roster,agent.id);
      if (ids.length) {
        // A directed message must not also submit the run or put it on hold.
        delete output.managerDecision;
        output.mentionAgentIds = ids;
      }
    }
    artifacts = await capture(files, runId, trace.id, task.workspacePath, before, output, effectiveNode, delivery.purpose);
    store.transaction(() => acceptDelivery(store, delivery, trace, agent, output, artifacts));
  } catch (error) {
    if (savedQuestions()) { await settleClarification(savedQuestions()); return; }
    if (error instanceof RoutingError) {
      // The rejected routing transaction has rolled back, including all partial
      // messages/queues and completion. Preserve actual work independently from
      // whether the coordination envelope could be applied.
      store.transaction(() => {
        store.acceptNodeResult(runId, node.id, trace.id, output, artifacts);
        store.addMessage({ runId, workflowNodeId: node.id, traceId: trace.id, sender: { type: 'agent', id: agent.id, name: agent.name }, kind: agent.id === run.manager.id ? 'manager_decision' : 'handoff', content: output.summary || '本轮工作已返回。' });
        store.rejectDispatchRouting(delivery.id, trace.id, error.message);
      });
      return;
    }
    if (store.getDispatch(delivery.id)?.manualStopMessageId) return;
    const cancelled = error instanceof RuntimeCancelledError || error.name === 'AbortError';
    diagnostic("task.dispatch_failed", { error, traceId: trace.id, agentId: agent.id, workflowNodeId: node.id });
    const failure = traceFailureSummary(error);
    store.transaction(() => {
      store.completeTrace(trace.id, { status: cancelled ? "cancelled" : "failed", error: failure });
      if (error instanceof RuntimeSessionMissingError) store.resetMemberSession(trace.id, failure);
      const kind = cancelled ? null : failureKindOf(error);
      const immediate = error instanceof RuntimeSessionMissingError || ["paused", "cancelled"].includes(store.getRun(runId).status);
      const failureFact = kind ? { kind, signature: failureSignature(kind, failure) } : null;
      if (failureFact) failureFact.streak = delivery.lastErrorSignature === failureFact.signature ? (delivery.errorStreak || 1) + 1 : 1;
      const retrySession = error instanceof RuntimeSessionMissingError && delivery.lastErrorKind !== 'session';

      if (cancelled || immediate && !(error instanceof RuntimeSessionMissingError) || retrySession) {
        store.retryDispatch(delivery.id, failure, immediate ? 0 : 300000, failureFact);
      } else if (error instanceof RuntimeInvocationError && error.transient) {
        store.retryTransientDispatch(delivery.id, failure, failureFact, autoRetryDelayMs);
      } else {
        store.stopFailedDispatch(delivery.id, failure, failureFact);
      }
      store.addEvent({
        type: cancelled ? "trace.cancelled" : "trace.failed", runId, actor: { type: "agent", id: agent.id, name: agent.name },
        message: (cancelled ? "Trace 已停止：" : "Trace 未完成：") + failure,
        data: { traceId: trace.id, dispatchId: delivery.id, workflowNodeId: node.id, ...(cancelled ? {} : { auditVersion: 2, failureKind: kind }) }
      });
    });
    if (store.getRun(runId).status === "cancelled" && !delivery.interactionOnly) throw error;
  } finally {clearTimeout(clarificationDeadline);unregister();release?.();}
}

// One dispatcher owns Run preparation; each employee has its own in-flight call.
const executions = new WeakMap();
export function isRunExecuting(store, runId) { return Boolean(executions.get(store)?.has(runId)); }
export function executeRun(store, runId, options = {}) {
  let active = executions.get(store); if (!active) { active = new Map(); executions.set(store, active); }
  const existing = active.get(runId);
  if (existing) { existing.wake?.(); return existing.promise; }
  const control = {};
  active.set(runId, control);
  control.promise = withDiagnosticContext({ source: "task", runId }, () => drainRun(store, runId, options, control)).finally(() => active.delete(runId));
  return control.promise;
}
async function drainRun(store, runId, options = {}, control = {}) {
  const { runFilesRoot = desktopServiceStoragePaths().runFilesRoot, resolveGitCredential = null, invoke = runRuntime, autoRetryDelayMs } = options;
  const files = createRunFiles({ root: runFilesRoot, resolveGitCredential });
  try {
    let run = store.getRun(runId);
    if (!store.getRunRecoveryPlan(runId).shouldExecute) return;
    try {
      await files.prepareRun(runId);
      await files.prepareRunWorkspace(store.getRunTask(runId));
    } catch (error) {
      diagnostic("task.workspace_failed", { error, runId });
      const current = store.getRun(runId);
      if (["planning", "running", "review"].includes(current.status)) {
        store.failRun(runId, "运行文件或冻结仓库尚未准备好。请核对仓库来源、基线和本机文件权限后重试。");
      }
      return;
    }
    if (!store.hasRunTraces(runId)) {
      const task = store.getRunTask(runId);
      try { await files.captureStartingRepositories({...task,runId}); }
      catch (error) { diagnostic("workspace.repository_baseline_failed",{runId,error}); }
    }
    let runBaseline;
    try {
      runBaseline = await files.loadOrCreateWorkspaceBaseline(runId, store.getRunTask(runId).workspacePath, { allowCreate: !store.hasRunTraces(runId) });
    } catch (error) {
      diagnostic("task.workspace_baseline_failed", { error, runId });
      runBaseline = await files.snapshotWorkspace(store.getRunTask(runId).workspacePath, { excludeRunFiles: true }).catch(() => new Map());
    }
    store.initializeDispatches(runId);
    run = store.getRun(runId);
    if (run.status === "planning") { store.updateRun(runId, { status: "running" }); store.setTaskStatus(run.taskId, "running"); }
    const workers = new Map();
    let turns = 0, cancellationError = null;
    while (true) {
      const claimStartedAt = Date.now();
      store.syncWaiting(runId);
      if (!store.getRunTask(runId).archivedAt) {
        let delivery;
        while (turns < 80 && (delivery = store.claimDispatch(runId, workers.keys()))) {
          turns++;
          const claimed = delivery;
          const work = withDiagnosticContext({ source: "task", runId, taskId: run.taskId, dispatchId: claimed.id, workflowNodeId: claimed.workflowNodeId, agentId: claimed.recipientAgentId, attempt: claimed.attempts }, async () => {
            diagnostic("task.dispatch_started");
            await invokeDispatch(store, files, claimed, runBaseline, invoke, autoRetryDelayMs);
            diagnostic("task.dispatch_settled");
          }).catch(error => {
            if (store.getRun(runId).status === 'cancelled') cancellationError ||= error;
            diagnostic('task.worker_settled_error', { runId, error });
          }).finally(() => workers.delete(claimed.recipientAgentId));
          workers.set(claimed.recipientAgentId, work);
        }
      }
      if (!workers.size) break;
      // Idle Runs use patrol. An occupied Run also needs to wake when a peer's retry is due.
      const nextRetryAt = turns < 80 && store.nextProviderRetryAt(runId, claimStartedAt);
      let timer;
      try {
        const wake = new Promise(resolve => {
          control.wake = resolve;
          if (nextRetryAt) timer = setTimeout(resolve, Math.max(0, Date.parse(nextRetryAt) - Date.now()));
        });
        await Promise.race([...workers.values(), wake]);
      } finally { clearTimeout(timer); control.wake = null; }
    }
    if (cancellationError) throw cancellationError;
    if (turns >= 80) store.addEvent({ type: "run.manager_patrol_queued", runId, message: "本轮投递达到上限，剩余队列由巡检继续。", data: {} });
  } catch (error) {
    if (store.getRun(runId).status === "cancelled") throw error;
    diagnostic("task.orchestration_error", { runId, error });
    store.addEvent({ type: "run.manager_patrol_queued", runId, message: "编排未完成，保留队列等待巡检。", data: { auditVersion: 2, error: traceFailureSummary(error) } });
  } finally { await flushWorkspaceScan(files); }
}
export function requestHumanIntervention(store, runId, messageId) {
  const message = store.getRunMessage(runId, messageId);
  if (!message) throw new Error("人工消息不存在");
  const run = store.getRun(runId), task = store.getRunTask(runId);
  if (run.status === "failed") throw new Error("任务因错误中断，请先重试失败员工");
  const ids = message.recipient.members?.map(member => member.id) || [message.recipient.type === "agent" ? message.recipient.id : run.manager.id];
  store.transaction(() => {
    for (const id of ids) store.enqueueDispatch(runId, {
      recipientAgentId: id, workflowNodeId: store.memberResponsibility(runId, id) || task.workflowSnapshot.nodes[0].id,
      purpose: message.kind === "inquiry" ? "inquiry" : id === run.manager.id ? "manager" : "instruction",
      messageIds: [messageId], sourceMessageId: messageId, dedupeKey: ids.length === 1 ? "message:" + messageId : `message:${messageId}:${id}`,
    });
  });
  return store.getRun(runId);
}
export function terminateRun(store, runId, reason) {
  if (["completed", "cancelled"].includes(store.getRun(runId).status)) return stopInquiries(store, runId);
  const run = store.cancelRun(runId, reason); terminateExecution(runId, reason); return run;
}
export function stopInquiries(store, runId) {
  const executing = store.listDispatches(runId).some((item) => item.interactionOnly && item.status === "claimed");
  store.cancelInquiries(runId);
  if (executing) terminateExecution(runId, "用户停止答疑");
  return store.getRun(runId);
}
export function pauseRun(store, runId, reason) { const run = store.pauseRun(runId, reason); store.cancelInquiries(runId); terminateExecution(runId, reason); return run; }
export function resumeRun(store, runId) { return store.resumeRun(runId); }
