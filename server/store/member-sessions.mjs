import { nativeSessionId, RUNTIME_IDS, runtimeDisplayName } from "../../client/runtime-providers.mjs";
import { openingUsage } from "../runtime/usage.mjs";
import { clarificationMessage, clone, now } from "./shared.mjs";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";

// Prepare member sessions and acknowledge their accepted inputs.
export function memberSessionCommands(
  { addEvent, currentRunAgent, getRun, getTrace, journal, runAgent, runtimeConnectionKey, save, sessionHandover },
) {
  return {
    memberResponsibility(runId, agentId) {
      const item = journal.select("dispatches", "runId", runId).findLast((item) =>
        item.recipientAgentId === agentId && ["node", "instruction"].includes(item.purpose)
      );
      return item?.workflowNodeId || null;
    },
    // `runtime` is the Runtime this invocation actually uses. The orchestrator
    // pins the one read by getRunAgent before waiting for execution resources,
    // so the native session, the Trace and the Provider call cannot disagree.
    prepareMemberSession(dispatchId, traceId, cwd, runtime = null) {
      const delivery = this.getDispatch(dispatchId), current = getRun(delivery.runId), trace = getTrace(traceId);
      runtime ||= currentRunAgent(current, trace?.agentId)?.runtime;
      if (
        delivery.status !== "claimed" || trace?.dispatchId !== dispatchId || trace.status !== "running" ||
        !isAbsolute(cwd) || !RUNTIME_IDS.includes(runtime?.provider)
      ) throw new Error("会话必须绑定已领取的成员执行");
      current.memberSessions ||= {};
      let session = current.memberSessions[delivery.recipientAgentId];
      if (session && session.cwd !== cwd) throw new Error("同一成员会话的工作目录不能改变");
      const actor = { type: "agent", id: trace.agentId, name: trace.agentName ?? runAgent(current, trace.agentId).name },
        connectionKey = runtimeConnectionKey(runtime);
      // Sessions saved before connection tracking belong to the frozen Runtime.
      if (session && !session.connectionKey) {
        const frozen = runAgent(current, trace.agentId).runtime;
        Object.assign(session, {
          provider: frozen.provider,
          model: frozen.model || "",
          connectionKey: runtimeConnectionKey(frozen),
        });
      }
      if (session && session.connectionKey !== runtimeConnectionKey(runtime, session.model)) {
        // Another Provider cannot resume this native conversation. Keep the
        // platform receipts. The new provider receives the ordered history as reference.
        const from = { provider: session.provider, model: session.model || "" },
          to = { provider: runtime.provider, model: runtime.model || "" };
        if (session.provider !== runtime.provider || !session.handover) {
          session.handover = sessionHandover("runtime_changed", session, session.sessionId);
        }
        session.sessionId = null;
        session.nativeConfirmed = false;
        delete session.inputContext;
        delete session.instructionsSha;
        addEvent({
          type: "session.runtime_changed",
          runId: current.id,
          actor,
          message: `员工 Runtime 已从 ${runtimeDisplayName(from)} 切换为 ${
            runtimeDisplayName(to)
          }；已建立新会话，已确认的平台消息不会重新派发。`,
          data: { traceId, dispatchId, from, to, previousSessionId: session.handover.previousSessionId },
        });
      }
      const needsNativeConfirmation = runtime.provider !== "claude-code";
      const resume = Boolean(session?.sessionId && (!needsNativeConfirmation || session.nativeConfirmed));
      if (!session?.sessionId) {
        session = {
          ...session,
          sessionId: randomUUID(),
          usageBaseline: null,
          cwd,
          createdAt: now(),
          lastTraceId: traceId,
        };
        current.memberSessions[delivery.recipientAgentId] = session;
      }
      Object.assign(session, {
        provider: runtime.provider,
        model: runtime.model || "",
        connectionKey,
        lastTraceId: traceId,
      });
      trace.usage = openingUsage(runtime, session, resume);
      trace.runtime = { provider: runtime.provider, model: runtime.model || "", ...(runtime.effort ? { effort: runtime.effort } : {}) };
      trace.providerSessionId = needsNativeConfirmation && !session.nativeConfirmed ? null : session.sessionId;
      trace.sessionMode = resume ? "resume" : "new";
      addEvent({
        type: resume ? "session.resumed" : "session.created",
        runId: current.id,
        actor,
        message: resume ? "续接该成员的既有会话。" : "为该成员建立独立会话。",
        data: { traceId, dispatchId, sessionId: session.sessionId },
      });
      save();
      return { ...clone(session), resume };
    },

    bindProviderSession(traceId, providerSessionId) {
      const trace = getTrace(traceId),
        current = getRun(trace?.runId),
        session = current?.memberSessions?.[trace?.agentId];
      if (
        !session || session.lastTraceId !== traceId || trace.status !== "running" ||
        session.provider === "claude-code" || !nativeSessionId(providerSessionId)
      ) throw new Error("Provider 会话绑定无效");
      if (session.nativeConfirmed && session.sessionId !== providerSessionId) {
        throw new Error("Provider 会话与成员绑定不一致");
      }
      session.sessionId = providerSessionId;
      session.nativeConfirmed = true;
      trace.providerSessionId = providerSessionId;
      save();
    },

    memberInputMessages(dispatchId, { includeCurrent = false } = {}) {
      const delivery = this.getDispatch(dispatchId), current = getRun(delivery.runId);
      const messages = journal.select("messages", "runId", current.id);
      const positions = new Map(messages.map((row,i)=>[row.id,i+1]));
      const session = current.memberSessions?.[delivery.recipientAgentId];
      const received = new Set(session?.inputMessageIds || []);
      const through = positions.get(session?.inputThroughMessageId) || 0;
      // Seeing another member's message as background does not consume a
      // subsequent assignment. A retry of the same assignment must not replay it.
      const currentIds = new Set(includeCurrent ? delivery.messageIds : []);
      for (const id of delivery.acceptedMessageIds || []) currentIds.delete(id);
      // The member's last confirmed snapshot closes the entire background
      // window, including overflow. Explicit deliveries keep their own receipts.
      return clone(
        messages.filter((item, index) =>
          (currentIds.has(item.id) || (index >= through && !received.has(item.id))) && ["agent", "human"].includes(item.sender.type) &&
          item.sender.id !== delivery.recipientAgentId
        ).map(row => {
          const item = {...clarificationMessage(row), sequence:positions.get(row.id), replyToSequence:positions.get(row.replyToMessageId)};
          if (!currentIds.has(item.id) || !['consultation_answer','clarification_answer'].includes(item.kind)) return item;
          const question = clarificationMessage(journal.get('messages', item.replyToMessageId));
          return question?.runId === current.id && question.sender.id === delivery.recipientAgentId
            ? { ...item, originalRequest: question.content, ...(question.clarification?.questions && {originalQuestions:question.clarification.questions}) } : item;
        }),
      );
    },

    confirmMemberInput(traceId, messageId, inputContext, messageIds, instructionsSha) {
      const trace = getTrace(traceId),
        current = getRun(trace?.runId),
        session = current?.memberSessions?.[trace?.agentId];
      if (!session || session.lastTraceId !== traceId) throw new Error("不能确认其他成员会话的输入");
      if (messageId && !journal.select("messages", "runId", current.id).some((item) => item.id === messageId)) {
        throw new Error("输入游标不属于 Run");
      }
      const delivered = messageIds || this.memberInputMessages(trace.dispatchId).map((item) => item.id);
      if (delivered.some((id) => !journal.select("messages", "runId", current.id).some((item) => item.id === id))) {
        throw new Error("输入消息不属于 Run");
      }
      const delivery = journal.get("dispatches", trace.dispatchId);
      if (delivery) {
        const accepted = new Set(delivered);
        delivery.acceptedMessageIds = [...new Set([...(delivery.acceptedMessageIds || []),
          ...delivery.messageIds.filter(id => accepted.has(id))])];
      }
      session.inputMessageIds = [...new Set([...(session.inputMessageIds || []), ...delivered])];
      session.inputThroughMessageId = messageId;
      if (inputContext) session.inputContext = clone(inputContext);
      if (instructionsSha) session.instructionsSha = instructionsSha;
      // The handover request reached a native session that made progress.
      delete session.handover;
      save();
    },

    resetMemberSession(traceId, reason) {
      const trace = getTrace(traceId),
        current = getRun(trace?.runId),
        session = current?.memberSessions?.[trace?.agentId];
      if (!session || session.sessionId !== trace.providerSessionId || session.lastTraceId !== traceId) {
        throw new Error("不能重建其他执行的会话");
      }
      const previousSessionId = session.sessionId;
      session.handover ||= sessionHandover("session_lost", session, previousSessionId);
      session.sessionId = null;
      session.nativeConfirmed = false;
      delete session.usageBaseline;
      delete session.inputContext;
      delete session.instructionsSha;
      addEvent({
        type: "session.reset",
        runId: current.id,
        actor: { type: "agent", id: trace.agentId, name: trace.agentName ?? runAgent(current, trace.agentId).name },
        message: "原生会话不可用，下次创建新会话并先回顾控制台历史；已确认的平台消息不重放。",
        data: { traceId, sessionId: previousSessionId, reason },
      });
      save();
    },
  };
}
