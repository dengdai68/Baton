import { askUserInput, tasks } from "../../client/contracts/tasks.mjs";
import { assertContract } from "./inputs.mjs";
import { clarificationMessage, clone, humanMember, id, now, soleRunningNode, text } from "./shared.mjs";
import { createHash } from "node:crypto";

// Route questions, handoffs, attachments and human messages within a Run.
export function collaborationCommands(
  {
    addEvent,
    assertRuntimeEnabled,
    beginWait,
    currentEmployee,
    employeeConfiguration,
    getAgent,
    getRun,
    getTask,
    getTrace,
    journal,
    notify,
    resolveAgentRuntime,
    runAgent,
    save,
    state,
    withRoleSnapshot,
  },
) {
  function reopenAcceptance(run, task, actor, data = {}) {
    run.status = task.status = 'running';
    run.deliveryReview = run.acceptanceRequest = null;
    task.updatedAt = now();
    addEvent({ type: 'run.acceptance_reopened', runId: run.id, actor, data,
      message: data.reason ? '按用户要求继续执行：' + data.reason : '人类选择继续执行，重新进入团队协作并等待新的验收结论。' });
  }

  return {
    pendingQuestions(runId) {
      const ids = journal.select("dispatches", "status", "waiting").filter((item) => item.runId === runId).map((item) =>
        item.waitingQuestionIds || [item.waitingMessageId]
      ).flat();
      return clone(ids.map((id) => journal.get("messages", id)).filter(Boolean).map(clarificationMessage));
    },

    syncWaiting(runId) {
      const current = getRun(runId), task = getTask(current.taskId);
      const question = this.pendingQuestions(runId).find((item) => item.recipient.type === "human") ||
        this.pendingQuestions(runId).at(-1);
      const previous = current.status;
      current.waitingNodeId = question?.workflowNodeId || null;
      current.waitingConversationId = question?.conversationId || null;
      current.waitingAgentId = question?.recipient.type === "agent" ? question.recipient.id : null;
      if (!["paused", "cancelled", "completed", "failed", "awaiting_acceptance"].includes(current.status)) {
        if (question?.recipient.type === "human") {
          current.status = "awaiting_human";
          task.status = "awaiting_human";
        } else if (current.status === "awaiting_human") {
          current.status = "running";
          task.status = "running";
        }
      }
      save();
      if (current.status === "awaiting_human" && current.status !== previous) {
        beginWait(runId, current.status, question.createdAt);
      }
    },

    sendMemberMessage(delivery, sender, traceId, content, ids) {
      const run = getRun(delivery.runId);
      const members = ids.map(id => {
        const member = runAgent(run,id);
        if (!member || id === sender.id) throw Error('接收者必须是本任务其他成员');
        return {id,name:member.name};
      });
      const message = this.addMessage({
        runId:run.id, workflowNodeId:delivery.workflowNodeId, traceId, sender, content, kind:'handoff',
        ...(members.length === 1 ? {recipientAgentId:members[0].id} : {recipients:members})
      });
      this.completeDispatch(delivery.id);
      for (const {id} of members) {
        this.enqueueDispatch(run.id, {
          recipientAgentId:id, workflowNodeId:soleRunningNode(run) || this.memberResponsibility(run.id,id) || delivery.workflowNodeId,
          purpose:delivery.purpose === 'inquiry' ? 'inquiry' : id === run.manager.id ? 'manager' : sender.id === run.manager.id ? 'node' : 'instruction',
          messageIds:[message.id], sourceMessageId:message.id, dedupeKey:`message:${message.id}:${id}`
        });
      }
    },

    handoffDispatch(dispatchId, recipientAgentId, content, traceId) {
      return this.transaction(() => {
        const delivery = journal.get("dispatches", dispatchId), current = getRun(delivery?.runId);
        if (!delivery || !this.canExecuteDispatch(dispatchId)) throw new Error("当前投递不能交接");
        if (recipientAgentId === delivery.recipientAgentId) throw new Error("不能 @ 自己");
        const sender = runAgent(current, delivery.recipientAgentId);
        if (recipientAgentId === humanMember.id) {
          throw new Error("handoff 仅用于其他员工；向用户提问请用 baton_team.ask_user");
        }
        if (!runAgent(current, recipientAgentId)) throw new Error("交接接收者不属于当前 Run");
        if (delivery.purpose === "consultation") {
          const parent = journal.get("dispatches", delivery.parentDispatchId);
          if (parent?.recipientAgentId === recipientAgentId) {
            const message = this.answerQuestion(current.id, parent.waitingMessageId, content, {
              type: "agent",
              id: sender.id,
              name: sender.name,
            }, traceId, [], { resumeRequester:true });
            this.completeDispatch(dispatchId);
            return message;
          }
          return this.askQuestion(dispatchId, { audience: "agent", recipientAgentId, question: content }, traceId);
        }
        const message = this.addMessage({
          runId: current.id,
          workflowNodeId: delivery.workflowNodeId,
          traceId,
          sender: { type: "agent", id: sender.id, name: sender.name },
          recipientAgentId,
          kind: "handoff",
          content,
        });
        this.completeDispatch(dispatchId);
        this.enqueueDispatch(current.id, {
          recipientAgentId,
          workflowNodeId: this.memberResponsibility(current.id, recipientAgentId) || delivery.workflowNodeId,
          purpose: recipientAgentId === current.manager.id ? "manager" : "instruction",
          messageIds: [message.id],
          sourceMessageId: message.id,
          dedupeKey: "handoff-message:" + message.id,
        });
        return message;
      });
    },

    askQuestion(dispatchId, consultation, traceId) {
      return this.transaction(() => {
        const delivery = journal.get("dispatches", dispatchId), current = getRun(delivery?.runId);
        if (!delivery || delivery.status !== "claimed") throw new Error("咨询投递未领取");
        const questionType = consultation.questionType || "协作",
          routingReason = consultation.routingReason || "员工请求转交";
        const considered = Array.isArray(consultation.consideredMemberIds) ? consultation.consideredMemberIds : [];
        const human = consultation.audience === "human", recipientId = consultation.recipientAgentId;
        if (human && getTask(current.taskId).kind === "automation") {
          throw new Error("自动化不接受人类澄清，请咨询经理或其他员工；无法继续则明确报告错误");
        }
        if (!human && consultation.audience !== "agent") throw new Error("咨询受众无效");
        if (!human && (!runAgent(current, recipientId) || recipientId === delivery.recipientAgentId)) {
          throw new Error("消息需要一个可送达的其他成员");
        }
        const sender = runAgent(current, delivery.recipientAgentId);
        const message = this.addMessage({
          runId: current.id,
          workflowNodeId: delivery.workflowNodeId,
          traceId,
          conversationId: id("conversation"),
          sender: { type: "agent", id: sender.id, name: sender.name },
          recipientHuman: human,
          recipientAgentId: human ? null : recipientId,
          kind: human ? "clarification_question" : "agent_consultation",
          content: consultation.question,
          questionType,
          routingReason,
          consideredMemberIds: considered,
        });
        delivery.autoRetryCount = 0;
        delete delivery.continueRequested;
        delivery.status = "waiting";
        delivery.waitingMessageId = message.id;
        delivery.updatedAt = now();
        delivery.messageIds.push(message.id);
        delete delivery.routingError;
        delete delivery.routingCorrectionCount;
        if (!human) {
          this.enqueueDispatch(current.id, {
            recipientAgentId: recipientId,
            workflowNodeId: this.memberResponsibility(current.id, recipientId) || delivery.workflowNodeId,
            purpose: "consultation",
            messageIds: [message.id],
            sourceMessageId: message.id,
            parentDispatchId: delivery.id,
            dedupeKey: "question:" + message.id,
          });
        }
        this.syncWaiting(current.id);
        if (human && current.status === "awaiting_human") {
          const task = getTask(current.taskId);
          notify({ id: message.id, type: "run.awaiting_human", runId: current.id, taskId: task.id, title: task.title });
        }
        return message;
      });
    },

    canResumeExecution({ taskId, runId, dispatchId, traceId, agentId }) {
      const run = getRun(runId), delivery = journal.get('dispatches', dispatchId);
      if (run?.status !== 'awaiting_acceptance' || run.taskId !== taskId || getTask(taskId).archivedAt ||
          delivery?.runId !== runId || delivery.status !== 'claimed' || delivery.purpose !== 'inquiry' ||
          delivery.parentDispatchId || delivery.recipientAgentId !== agentId || delivery.traceIds.at(-1) !== traceId) return false;
      const trace = getTrace(traceId), source = journal.get('messages', delivery.sourceMessageId);
      return Boolean(trace?.status === 'running' && trace.runId === runId && trace.dispatchId === dispatchId &&
        trace.agentId === agentId && source?.runId === runId && source.kind === 'inquiry' && source.sender.type === 'human' &&
        (source.recipient.id === agentId || source.recipient.members?.some(member => member.id === agentId)));
    },

    resumeExecution(context, args) {
      return this.transaction(() => {
        if (!this.canResumeExecution(context)) throw new Error('当前入口不能恢复执行，请核对任务状态');
        if (typeof args?.reason !== 'string' || !args.reason.trim() || args.reason.length > 500 || Object.keys(args).length !== 1)
          throw new Error('当前入口只接受 1–500 字的 reason');
        const { runId, taskId, agentId, dispatchId, traceId } = context;
        const run = getRun(runId), delivery = journal.get('dispatches', dispatchId);
        const purpose = agentId === run.manager.id ? 'manager' : 'instruction';
        delivery.interactionOnly = false;
        delivery.purpose = purpose;
        getTrace(traceId).type = purpose;
        reopenAcceptance(run, getTask(taskId), { type:'agent', id:agentId, name:runAgent(run,agentId).name },
          { reason:args.reason.trim(), dispatchId, traceId, messageId:delivery.sourceMessageId });
        save();
        return { status:run.status, purpose };
      });
    },

    validateCoordination({taskId, runId, dispatchId, traceId, agentId}, args) {
      const run = getRun(runId), delivery = journal.get('dispatches', dispatchId), trace = getTrace(traceId);
      if (run?.taskId !== taskId || delivery?.runId !== runId || delivery.recipientAgentId !== agentId ||
          delivery.traceIds.at(-1) !== traceId || trace?.status !== 'running' || trace.dispatchId !== dispatchId ||
          trace.agentId !== agentId || trace.clarificationQuestionIds || !this.canExecuteDispatch(dispatchId) ||
          delivery.interactionOnly || delivery.purpose === 'inquiry') throw Error('当前投递不能协调，请先核对执行状态');
      if (['assign','wait','submit'].includes(args.action) && (delivery.purpose !== 'manager' || agentId !== run.manager.id))
        throw Error('只有经理协调轮能派工、等待或提交验收');
      if (args.action === 'fail' && getTask(taskId).kind !== 'automation') throw Error('仅自动化可报告执行失败');
      if (args.action === 'wait' && !this.listDispatches(runId).some(d => d.id !== dispatchId && !['done','cancelled'].includes(d.status)))
        throw Error('没有未完成工作可等待');
    },

    canAskUser({ taskId, runId, dispatchId, traceId, agentId }) {
      const run = getRun(runId), task = getTask(taskId), delivery = journal.get('dispatches', dispatchId), trace = getTrace(traceId);
      return Boolean(task && task.kind !== 'automation' && !task.archivedAt && run?.taskId === taskId &&
        ['running', 'review', 'awaiting_human'].includes(run.status) && delivery?.runId === runId &&
        delivery.status === 'claimed' && !delivery.interactionOnly && delivery.purpose !== 'inquiry' &&
        delivery.recipientAgentId === agentId && delivery.traceIds.at(-1) === traceId &&
        trace?.runId === runId && trace.dispatchId === dispatchId && trace.agentId === agentId && trace.status === 'running' && !trace.clarificationQuestionIds);
    },

    askUser(context, args) {
      return this.transaction(() => {
        if (!this.canAskUser(context)) throw new Error('本轮执行已结束或不能向用户提问');
        assertContract(args, askUserInput, 'input');
        const questions = args.questions.map(({question,reason,options = [],multiSelect = false,allowInput = true}, i) => {
          const field = `questions[${i}]`;
          if (!allowInput && !options.length) throw new Error(`${field}.allowInput 仅选择题可关闭输入`);
          if (options.length === 1) throw new Error(`${field}.options 至少需要两个选项`);
          const choices = options.map(({label,description}) => ({label:text(label,`${field}.options.label`),
            ...(description?.trim() && {description:text(description,`questions[${i}].options.description`)})}));
          if ((multiSelect && !choices.length) || new Set(choices.map(option=>option.label)).size !== choices.length)
            throw new Error(`${field} 的选项重复或多选题没有选项`);
          return {question:text(question,`${field}.question`), reason:text(reason,`${field}.reason`), options:choices, multiSelect, ...(choices.length > 0 && {allowInput})};
        });
        const {runId,taskId,dispatchId,traceId,agentId} = context;
        const run = getRun(runId), delivery = journal.get('dispatches', dispatchId), sender = runAgent(run, agentId);
        const [{question,...single}] = questions;
        const saved = this.addMessage(clarificationMessage({runId,traceId,
          workflowNodeId:delivery.workflowNodeId,conversationId:id('conversation'),sender:{type:'agent',id:agentId,name:sender.name},
          recipientHuman:true,kind:'clarification_question',
          content:question,
          clarification:questions.length === 1 ? single : {questions}}));
        delivery.status = 'waiting';
        delivery.waitingMessageId = saved.id;
        delivery.messageIds.push(saved.id);
        delivery.updatedAt = now();
        delivery.autoRetryCount = 0;
        delete delivery.continueRequested;
        delete delivery.routingError;
        delete delivery.routingCorrectionCount;
        getTrace(traceId).clarificationQuestionIds = [saved.id];
        this.syncWaiting(runId);
        notify({id:saved.id,type:'run.awaiting_human',runId,taskId,title:getTask(taskId).title});
        return {status:'waiting',questionId:saved.id,sequence:saved.sequence,questionCount:questions.length};
      });
    },

    answerQuestion(runId, questionId, content, sender, traceId = null, attachmentIds = [], {resumeRequester = false, selectedIndices, answers} = {}) {
      return this.transaction(() => {
        const current = getRun(runId), question = journal.get("messages", questionId);
        const waiting = journal.select("dispatches", "runId", runId).find((item) =>
          item.status === "waiting" && (item.waitingQuestionIds || [item.waitingMessageId]).includes(questionId)
        );
        if (
          !current || getTask(current.taskId).archivedAt || !waiting || question?.runId !== runId ||
          (sender.type === "human" && !["running", "review", "awaiting_human", "paused"].includes(current.status)) ||
          (sender.type !== "human" && question?.recipient.id !== sender.id) || question?.recipient.type !== sender.type
        ) throw new Error("不存在匹配的待回答问题");
        const resolveAnswer = ({options,multiSelect,allowInput}, {selectedIndices:indices = [], content:text = ''}) => {
          if ((!multiSelect && indices.length > 1) || indices.some(index=>!options[index])) throw new Error('澄清答复的选项无效');
          if (allowInput === false && (text.trim() || !indices.length)) throw new Error('此题仅允许选择选项，至少选择一项');
          const selected = [...indices].sort((a,b)=>a-b);
          return {selectedIndices:selected,text:text.trim(),
            content:[selected.map(index=>options[index].label).join('、'),text.trim()].filter(Boolean).join('\n\n')};
        };
        let clarificationAnswer;
        const questions = question.clarification?.questions;
        if (questions) {
          if (answers?.length !== questions.length || selectedIndices !== undefined || content.trim()) throw new Error('请按原题顺序一次提交全部答案');
          const used = new Set();
          const rows = questions.map((q,i) => {
            const answer = resolveAnswer(q,answers[i]);
            const attachmentIndices = answers[i].attachmentIndices || [];
            if (!answer.content && !attachmentIndices.length) throw new Error('第'+(i+1)+'题未回答');
            for (const index of attachmentIndices) {
              if (!attachmentIds[index] || used.has(index)) throw new Error('答复附件下标无效或重复');
              used.add(index);
            }
            return {...answer,attachmentIndices};
          });
          if (used.size !== attachmentIds.length) throw new Error('请指定每个附件所属题目');
          clarificationAnswer = {answers:rows};
          content = rows.map((row,i)=>(i+1)+'. '+(row.content || '见附件')).join('\n');
        } else if (answers !== undefined) throw new Error('仅多题澄清可提交整批答案');
        else if (question.clarification) {
          const resolved = resolveAnswer(question.clarification,{selectedIndices,content});
          clarificationAnswer = {selectedIndices:resolved.selectedIndices,text:resolved.text};
          content = resolved.content;
        } else if (selectedIndices !== undefined) throw new Error('此问题没有可选答案');
        const message = this.addMessage({
          runId,
          workflowNodeId: question.workflowNodeId,
          conversationId: question.conversationId,
          replyToMessageId: questionId,
          traceId,
          sender,
          recipientAgentId: question.sender.id,
          kind: sender.type === "human" ? "clarification_answer" : "consultation_answer",
          content,
          attachmentIds, clarificationAnswer,
        });
        if (sender.type === 'agent' && !resumeRequester) {
          // A plain answer ends the exchange. Close nested waits without waking their authors.
          let parent = waiting;
          while (parent?.status === 'waiting') {
            this.completeDispatch(parent.id,{answeredQuestionId:parent.waitingMessageId});
            const ancestor = parent.parentDispatchId && journal.get('dispatches',parent.parentDispatchId);
            parent = ancestor?.waitingMessageId === parent.sourceMessageId ? ancestor : null;
          }
          this.syncWaiting(runId);
          return message;
        }
        const remaining = waiting.waitingQuestionIds?.filter(id=>id!==questionId) || [];
        waiting.waitingMessageId = remaining[0] || null;
        waiting.messageIds.push(message.id);
        waiting.updatedAt = now();
        if (remaining.length) waiting.waitingQuestionIds = remaining;
        else {
          delete waiting.waitingQuestionIds;
          waiting.status = "queued";
          waiting.nextRetryAt = null;
        }
        this.syncWaiting(runId);
        return message;
      });
    },

    updateRunMembers(runId, input = {}) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || task.archivedAt || ["completed", "cancelled"].includes(current.status)) {
          throw new Error("当前任务状态不允许修改成员");
        }
        assertContract(input, tasks.members.body);
        const selected = input.memberAgentIds.map((agentId) =>
          agentId === current.manager.sourceAgentId ? current.manager.id : agentId
        );
        if (new Set(selected).size !== selected.length) throw new Error("请勿重复选择同一员工");
        if (!selected.includes(current.manager.id)) throw new Error("任务必须保留当前项目经理");
        const before = current.participants.filter((item) =>
          item.type === "agent" && !(current.removedParticipantIds || []).includes(item.id)
        );
        const removed = before.filter((item) => !selected.includes(item.id));
        for (const member of removed) {
          if (
            journal.select("traces", "runId", runId).some((trace) =>
              trace.agentId === member.id && trace.status === "running"
            ) || journal.select("dispatches", "runId", runId).some((delivery) =>
              delivery.recipientAgentId === member.id && !["done", "cancelled"].includes(delivery.status)
            )
          ) throw new Error(`「${member.name}」仍有执行、待处理或等待回复的投递，暂不能移除`);
        }
        const added = selected.filter((id) => !before.some((member) => member.id === id));
        for (const agentId of added) {
          const employee = currentEmployee(agentId);
          if (!employee || employee.status !== "active") throw new Error("新增成员必须是可用数字员工");
          const frozen = current.participants.find((item) => item.id === agentId);
          if (!frozen) {
            assertRuntimeEnabled(resolveAgentRuntime(employee.runtime));
            current.participants.push({ ...withRoleSnapshot(employeeConfiguration(employee)), type: "agent" });
          }
        }
        current.removedParticipantIds = current.participants.filter((item) =>
          item.type === "agent" && !selected.includes(item.id)
        ).map((item) => item.id);
        task.updatedAt = now();
        addEvent({
          type: "run.members_updated",
          runId,
          actor: humanMember,
          message: "人类更新了当前任务成员；历史快照和记录保留。",
          data: { addedAgentIds: added, removedAgentIds: removed.map((item) => item.id) },
        });
        save();
        return {
          runId,
          memberAgentIds: selected,
          members: current.participants.filter((item) => item.type === "agent" && selected.includes(item.id)).map((
            { id, name, kind },
          ) => ({ id, name, kind })),
        };
      });
    },

    assertRunAttachmentUpload(runId) {
      const run = getRun(runId), task = getTask(run?.taskId);
      if (!run || task.archivedAt || task.kind === "automation" || run.status === "failed") {
        throw new Error("当前任务不接受附件，请先处理任务状态");
      }
    },

    registerRunAttachment(runId, record) {
      if (runId !== null) this.assertRunAttachmentUpload(runId);
      if (
        !record || !/^attachment_[a-f0-9-]{36}$/.test(record.id) || typeof record.name !== "string" ||
        !record.name.trim() || /[/\\\0]/.test(record.name) ||
        record.path !== `attachments/${record.id}/${record.name}` || !Number.isSafeInteger(record.bytes) ||
        record.bytes < 0 || record.bytes > 20 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(record.sha256)
      ) throw new Error("附件元数据无效");
      if (state.runAttachments.some((item) => item.id === record.id)) throw new Error("附件已存在");
      const item = { ...clone(record), runId, createdAt: now() };
      state.runAttachments.push(item);
      save();
      return clone(item);
    },

    getTaskAttachment(taskId, attachmentId, runId) {
      const record = getTask(taskId ?? getRun(runId)?.taskId)?.attachments?.find(file => file.id === attachmentId);
      if (!record && runId) return null;
      if (!record) throw new Error("附件不属于当前任务或不存在");
      return clone(record);
    },

    getRunAttachment(runId, attachmentId) {
      const record = journal.select("runAttachments", "runId", runId).find((item) => item.id === attachmentId);
      if (!record) throw new Error("附件不属于当前任务或不存在");
      return clone(record);
    },

    submitHumanMessage(runId, input, { initialize = false, actor = humanMember } = {}) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        // Internal commands use null for an absent address. Normalize before validating or hashing the logical message.
        const {recipientAgentId, replyToMessageId, content = "", selectedIndices, ...commandFields} = input;
        const attachmentIds = input.attachmentIds ?? [], clientRequestId = input.clientRequestId;
        assertContract({
          ...commandFields, content, attachmentIds, ...(selectedIndices !== undefined && {selectedIndices}), ...(recipientAgentId != null && {recipientAgentId}), ...(replyToMessageId != null && {replyToMessageId})
        }, tasks.message.body);
        if (input.resumeExecution && replyToMessageId) throw new Error("澄清回复不能同时继续执行");
        if (input.recipientAgentIds && (recipientAgentId != null || replyToMessageId != null))
          throw new Error("多位接收成员不能与单个接收人或澄清回复同时指定");
        if (input.answers && (!replyToMessageId || recipientAgentId != null)) throw new Error('整批答复必须指定原澄清消息且不能另选收件人');
        if (selectedIndices !== undefined && replyToMessageId == null) throw new Error('选择选项必须指定原澄清问题');
        const recipients = [...new Set(input.recipientAgentIds ?? [recipientAgentId ?? current?.manager.id])];
        const fingerprint = clientRequestId === undefined ? null : createHash("sha256").update(
          JSON.stringify({
            content,
            recipientAgentId: recipientAgentId ?? null,
            ...(input.resumeExecution && { resumeExecution: true }),
            ...(input.recipientAgentIds && { recipientAgentIds: [...recipients].sort() }),
            replyToMessageId: replyToMessageId ?? null,
            ...(input.answers && {answers:input.answers}),
            ...(selectedIndices !== undefined && {selectedIndices:[...selectedIndices].sort((a,b)=>a-b)}),
            attachmentIds,
          }),
        ).digest("hex");
        const previous = clientRequestId === undefined
          ? null
          : journal.select("messages", "clientRequestId", clientRequestId).find((message) =>
            message.runId === runId && message.sender.id === actor.id
          );
        if (previous) {
          if (previous.clientRequest.fingerprint !== fingerprint) {
            throw Object.assign(new Error("clientRequestId 已用于不同的协作内容、接收人、回复或附件"), {
              code: "CLIENT_REQUEST_CONFLICT",
            });
          }
          return { ...clone(previous.clientRequest.receipt), message: clone(previous), replayed: true };
        }
        if (!current || task.archivedAt) throw new Error("任务已归档，不接受新消息");
        if (current.status === "failed") {
          throw new Error("任务因错误中断，请先重试失败员工；当前不能发送消息或 @ 其他成员");
        }
        if (
          !input.replyToMessageId &&
          this.pendingQuestions(runId).some((question) => question.recipient.type === "human")
        ) throw new Error("任务正在等待人类澄清，请先回复待回答问题，不能追加新指令");
        // Keep first-send initialization in the same atomic command. Replays
        // return above without creating dispatches or waking execution.
        if (initialize) this.initializeDispatches(runId);
        const receipt = (result) => {
          if (clientRequestId === undefined) return result;
          const saved = journal.get("messages", result.message.id);
          const { message, ...flags } = result;
          saved.clientRequestId = clientRequestId;
          saved.clientRequest = { fingerprint, receipt: flags };
          return { ...result, message: clone(saved), replayed: false };
        };
        const awaitingAcceptance = current.status === "awaiting_acceptance";
        if (input.resumeExecution && !awaitingAcceptance) throw new Error("只有待验收的任务可以追加要求并继续执行");
        const resumeOnInstruction = current.status === "paused" && current.idlePatrolStopped === true;
        if (resumeOnInstruction) this.resumeRun(runId);
        const interactionOnly = ["completed", "cancelled", "paused"].includes(current.status) ||
          (awaitingAcceptance && !input.resumeExecution);
        if (input.resumeExecution) reopenAcceptance(current, task, actor);
        if (input.replyToMessageId) {
          const message = this.answerQuestion(
              runId,
              input.replyToMessageId,
              content,
              { type: "human", id: actor.id, name: actor.name },
              null,
              attachmentIds,
              {selectedIndices,answers:input.answers},
          );
          const queued = journal.select('dispatches','runId',runId).some(item=>item.status === 'queued' && item.messageIds.includes(message.id));
          return receipt({message, queued, resumed: !this.hasPendingHumanQuestion(runId) && current.status === 'running'});
        }
        const members = recipients.map(id => {
          const member = runAgent(current, id);
          if (!member) throw new Error("消息接收者不属于当前 Run");
          if (interactionOnly && getAgent(member.sourceAgentId || member.id)?.status === "deleted")
            throw new Error("此员工已删除，任务结束后不再接收新答疑");
          return { id: member.id, name: member.name };
        });
        const message = this.addMessage({
          runId, sender: { type: "human", id: actor.id, name: actor.name },
          ...(members.length === 1 ? { recipientAgentId: members[0].id } : { recipients: members }),
          content: input.content, attachmentIds, kind: interactionOnly ? "inquiry" : "instruction",
        });
        for (const member of members) {
          const purpose = interactionOnly ? "inquiry" : member.id === current.manager.id ? "manager" : "instruction";
          const defaultNode = task.workflowSnapshot.nodes[0].id;
          this.enqueueDispatch(runId, {
            recipientAgentId: member.id,
            workflowNodeId: purpose === "manager" ? defaultNode : this.memberResponsibility(runId, member.id) ||
              (purpose === "instruction" && soleRunningNode(current)) || defaultNode,
            purpose, messageIds: [message.id], sourceMessageId: message.id,
            dedupeKey: members.length === 1 ? "message:" + message.id : `message:${message.id}:${member.id}`,
          });
        }
        this.syncWaiting(runId);
        return receipt({ message, queued: true, resumed: resumeOnInstruction || Boolean(input.resumeExecution), interactionOnly });
      });
    },
  };
}

// Record collaboration messages, waits and reassessments.
export function messageCommands({ addEvent, assertNode, getRun, getTask, getTrace, journal, runAgent, save, state }) {
  return {
    addMessage(input = {}) {
      const current = getRun(input.runId);
      if (!current) throw new Error("Run 不存在");
      if (getTask(current.taskId).kind === "automation" && input.recipientHuman) {
        const source = journal.get("messages", input.replyToMessageId);
        const operatorReply = ["inquiry_answer", "manual_stop"].includes(input.kind) &&
          source?.runId === current.id && source.sender.type === "human";
        if (!operatorReply) throw new Error("自动化只允许员工与经理之间沟通");
      }
      const recipient = input.recipientHuman
        ? { type: "human", id: "human_operator", name: "你" }
        : input.recipientAgentId
        ? runAgent(current, input.recipientAgentId)
        : { type: "team", id: "team", name: "全体团队" };
      if (!recipient) throw new Error("消息接收者不属于当前 Run");
      const ids = input.attachmentIds ?? [];
      if (
        !Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== "string")
      ) throw new Error("每条消息最多 10 个不重复的附件");
      if (ids.length && input.sender && input.sender.type !== "human") throw new Error("只有人类上传消息可以绑定附件");
      const attachments = ids.map((id) => this.getRunAttachment(current.id, id));
      const content = attachments.length && (input.content === undefined || input.content === "")
        ? ""
        : text(input.content, "消息内容");
      const last = journal.select('messages','runId',current.id,{last:1})[0];
      const item = {
        id: id("message"),
        sequence: last ? (last.sequence ?? journal.select('messages','runId',current.id,{idsOnly:true}).length) + 1 : 1,
        runId: current.id,
        conversationId: input.conversationId || `conversation_${current.id}_${input.workflowNodeId || "general"}`,
        workflowNodeId: input.workflowNodeId || null,
        sender: input.sender || { type: "human", id: "human_operator", name: "你" },
        recipient: input.recipients
          ? { type: "agents", members: input.recipients, name: input.recipients.map(member => member.name).join("、") }
          : { type: recipient.type || "agent", id: recipient.id, name: recipient.name },
        traceId: input.traceId || null,
        startMessageId: input.traceId ? getTrace(input.traceId)?.inputMessageId || null : null,
        replyToMessageId: input.replyToMessageId || null,
        questionType: input.questionType || null,
        routingReason: input.routingReason || null,
        consideredMemberIds: input.consideredMemberIds || [],
        kind: input.kind || "instruction",
        content,
        ...(attachments.length ? { attachments } : {}),
        ...(input.clarification && {clarification:clone(input.clarification)}),
        ...(input.clarificationAnswer && {clarificationAnswer:clone(input.clarificationAnswer)}),
        createdAt: now(),
      };
      state.messages.push(item);
      addEvent({
        type: "message.sent",
        runId: current.id,
        actor: item.sender,
        message: item.content || `发送了 ${attachments.length} 个附件`,
        data: { messageId: item.id, conversationId: item.conversationId, workflowNodeId: item.workflowNodeId },
      });
      return clone(item);
    },

    waitForHuman(runId, nodeId, conversationId) {
      const current = getRun(runId);
      if (getTask(current.taskId).kind === "automation") throw new Error("自动化不等待人类澄清");
      current.waitingNodeId = nodeId;
      current.waitingAgentId = null;
      current.waitingConversationId = conversationId;
      current.status = "awaiting_human";
      getTask(current.taskId).status = "awaiting_human";
      save();
    },

    resumeHuman(runId, messageId) {
      const current = getRun(runId), message = journal.get("messages", messageId);
      if (!current?.waitingNodeId || !message || message.conversationId !== current.waitingConversationId) {
        throw new Error("当前 Run 没有匹配的人类澄清");
      }
      current.waitingNodeId = null;
      current.waitingAgentId = null;
      current.waitingConversationId = null;
      current.status = "running";
      getTask(current.taskId).status = "running";
      save();
      return clone(current);
    },

    waitForAgent(runId, nodeId, agentId, conversationId) {
      const current = getRun(runId);
      if (!runAgent(current, agentId)) throw new Error("被咨询数字员工不属于当前 Run");
      current.waitingNodeId = nodeId;
      current.waitingAgentId = agentId;
      current.waitingConversationId = conversationId;
      save();
    },

    resumeAgent(runId, conversationId) {
      const current = getRun(runId);
      if (!current?.waitingNodeId || !current.waitingAgentId || current.waitingConversationId !== conversationId) {
        throw new Error("当前 Run 没有匹配的角色协作");
      }
      current.waitingNodeId = null;
      current.waitingAgentId = null;
      current.waitingConversationId = null;
      save();
      return clone(current);
    },

    requestReplan(runId, messageId) {
      const current = getRun(runId);
      current.pendingMessageIds.push(messageId);
      save();
    },

    pendingMessages(runId) {
      const current = getRun(runId);
      return clone(
        (current?.pendingMessageIds || []).map((id) => journal.get("messages", id)).filter(Boolean).sort((a, b) =>
          journal.entry("messages", a.id).position - journal.entry("messages", b.id).position
        ),
      );
    },

    consumePendingMessages(runId) {
      getRun(runId).pendingMessageIds = [];
      save();
    },

    noteReassessment(runId, nodeIds, reason = "项目经理确认变更影响") {
      const current = getRun(runId);
      for (const nodeId of nodeIds) assertNode(current, nodeId);
      addEvent({ type: "run.reassessment_requested", runId, message: reason, data: { nodeIds } });
      save();
      return clone(current);
    },
  };
}
