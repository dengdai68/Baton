import { html } from "../html.mjs";
// Task start, retry, pause, completion, deletion and operator instructions.
import { requestId as newRequestId } from "../workspace/request-id.mjs";
import { $t } from "/client/i18n.mjs";
import { workspaceAgents } from "/client/console-projections.mjs";
import { state, workspaceView, runOfTask } from "./state.mjs";
import { acceptanceReview } from "./recovery.mjs";
import { $, toast, acceptanceCriteriaMarkup } from "./components.mjs";
import { api } from "./api.mjs";
import { openModal, closeModal } from "./dialogs.mjs";
import { advanceInbox, refreshInbox, renderInbox } from "./inbox.mjs";

/** Wire task start, retry, pause, completion, deletion and operator instructions. */
export function createTaskActions({ refresh, setView, confirmTaskOutgoing, renderCollaboration, loadCollaboration, loadWorkspace, newTaskModal }) {
  /** Start a task and preserve its identity if launch fails. */
  async function runTask(taskId, { taskCreated = false, taskUpdated = false } = {}) {
    try {
      const { run } = await api(`/api/tasks/${taskId}/run`, { method: "POST", body: "{}" });
      state.selectedRunId = run.id;
      state.selectedAgentId = null;
      toast($t("真实本机 Run 已启动"));
      await refresh({ quiet: true });
      setView("workspace");
      await loadWorkspace(run.id);
    } catch (error) {
      if (!taskCreated && !taskUpdated) { toast(error.message, true); return; }
      const saved = taskUpdated ? $t("任务修改已保存") : $t("任务已创建");
      // Task creation and Run launch are separate commands. A rejected launch
      // leaves a real backlog Task behind; a lost response might still have
      // started the Run. Re-read the authoritative summary before telling the
      // human which recovery action is safe.
      const refreshed = await refresh({ quiet: true });
      if (!refreshed) {
        toast($t("{0}，但启动响应未确认：{1}。无法重新读取任务中心，请恢复连接后刷新再确认。", [saved, error.message]), true);
        return;
      }
      const task = state.tasks.find((item) => item.id === taskId);
      const run = runOfTask(taskId);
      if (task?.status === "backlog" && !run) {
        toast($t("{0}，但未能启动 Run：{1}。任务已保留在任务中心，可再次启动。", [saved, error.message]), true);
        return;
      }
      toast($t("{0}，但启动响应未确认：{1}。已重新读取任务中心，请以当前状态继续。", [saved, error.message]), true);
    }
  }
  /** Read the selected task before opening its populated editor. */
  async function editTaskDraft(taskId) {
    try {
      const {task} = await api(`/api/tasks/${taskId}`);
      if (task.kind !== 'manual' || task.status !== 'backlog' || task.runs?.length) { toast($t("此任务已启动，不能编辑草稿。"),true); await refresh({quiet:true}); return; }
      await newTaskModal({existing:task});
    } catch (error) { toast(error.message,true); }
  }
  /** Submit a workspace message and reconcile the response with the sending draft. */
  async function sendInstruction(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const content = String(form.get("content") || "").trim();
    if (!content && !workspaceView().attachments?.length) return;
    /* 未 @ 成员交由 Store 路由给经理；精确回复由问题 ID 决定接收人。 */
    const agents = state.workspace ? workspaceAgents(state.workspace, state.agents) : [];
    const replyToMessageId = form.get("replyToMessageId") || null;
    if (!replyToMessageId && state.workspace.pendingQuestions?.some(item=>item.recipient.type==='human')) { toast($t("请在待答问题上点击「回复此问题」，再发送回答。"), true); return; }
    const targets = agents.filter((agent) => new RegExp(`@${agent.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\\s|[，,。.!！?？:：;；])`).test(content));
    if (!replyToMessageId && targets.length > 1) { toast($t("一条消息只能 @ 一位当前任务成员"), true); return; }
    const target = targets[0];
    const runId = state.selectedRunId;
    const view = workspaceView(runId);
    if (view.sending || state.workspace?.run.task.archivedAt) return;
    const draft = view.draft, draftRevision=view.draftRevision || 0;
    const readingList=globalThis.document?.querySelector('#collaboration-panel .human-message-list');
    const readingBefore=readingList?.clientHeight ? {top:readingList.scrollTop,following:readingList.scrollHeight-readingList.scrollTop-readingList.clientHeight<48} : view.collaborationScroll;
    const readingRevision=view.collaborationReadingRevision || 0;
    view.sending = true;
    const attachments = [...(view.attachments || [])];
    view.outbox ||= new Map();
    const signature=JSON.stringify({content,recipientAgentId:replyToMessageId ? null : target?.id ?? null,replyToMessageId,attachments:attachments.map(item=>item.id)});
    if(view.sendRequest?.signature!==signature)view.sendRequest={id:newRequestId(),signature};
    const replyQuestion=state.workspace.pendingQuestions?.find(item=>item.id===replyToMessageId) || view.outbox.get(view.sendRequest.id)?.replyQuestion;
    const outgoing={id:view.sendRequest.id,signature,content,draft,draftRevision,createdAt:new Date().toISOString(),status:'sending',attachments,replyToMessageId,replyQuestion,
      recipientName:replyToMessageId ? replyQuestion?.sender.name : (target || state.workspace.run.manager)?.name};
    view.outbox.set(outgoing.id,outgoing);
    view.draft = ''; view.attachments = []; view.sendRequest = null;
    const input = event.currentTarget.querySelector?.('#instruction-text');
    if (input) { input.value = ''; input.focus({preventScroll:true}); }
    view.jumpLatest=true;
    renderCollaboration(state.workspace, agents);
    if (input && state.selectedRunId === runId) input.ownerDocument.getElementById('instruction-text')?.focus({preventScroll:true});
    try {
      for (const item of attachments) if (!item.uploaded) {
        const result = await api(`/api/runs/${runId}/attachments?name=${encodeURIComponent(item.file.name)}`, {method:'POST',headers:{'Content-Type':'application/octet-stream'},body:item.file});
        item.uploaded = result.attachment;
      }
      const result = await api(`/api/runs/${runId}/messages`, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: outgoing.id, recipientAgentId: replyToMessageId ? undefined : target?.id,
          replyToMessageId: replyToMessageId || undefined, content, attachmentIds: attachments.map(item => item.uploaded.id)
        }),
      });
      confirmTaskOutgoing(view,outgoing,{message:result.message});
      toast(result.interactionOnly ? $t("问题已发送，仅答疑，不恢复业务流程") : result.resumed ? $t("澄清已发送，对应协作将继续") : $t("消息已入队，不打断正在执行的成员"));
      view.collaborationBrowsing = false;
      view.jumpLatest = true;
      void loadCollaboration(runId,{latest:true});
      // The POST receipt is already a persisted message. Display it now, then
      // refresh metadata/history independently; a read failure is not a send failure.
      if (state.selectedRunId === runId && state.currentView==='workspace') void loadWorkspace(runId).catch(error=>toast($t("消息已保存，记录刷新失败：{0}", [error.message]),true));
    } catch (error) { if(outgoing.status!=='confirmed'){
      outgoing.status='unconfirmed';outgoing.error=error.message;
      if(readingBefore && (view.collaborationReadingRevision || 0)===readingRevision)view.collaborationRestore=readingBefore;
      toast(error.message, true);
    } }
    finally { view.sending = false; if (state.currentView==='workspace' && state.workspace?.run.id === runId && view.tab==='collaboration') renderCollaboration(state.workspace,
      workspaceAgents(state.workspace, state.agents)); }
  }
  /** Show the frozen criteria and request explicit completion confirmation. */
  function openCompletionModal(runId, workspace = state.workspace?.run?.id === runId ? state.workspace : null) {
    const acceptance = acceptanceReview(workspace || {});
    if (!acceptance?.verified) return toast($t("当前任务尚未提交人类验收。"), true);
    const findings = acceptance.findings.map((finding) => html`<li>${finding}</li>`);
    const criteria = acceptanceCriteriaMarkup(acceptance);
    openModal(html`
    <h2>${$t("确认任务完成")}</h2>
    <p class="modal-intro">${$t("你正在代表人类确认「{0}」的交付。确认后 Run 会变为已完成；Trace、Artifact、消息和审计记录会继续保留。", [workspace.run.task.title])}</p>
    <section class="completion-review" aria-label="${$t("待确认的经理交接")}">
      <strong>${$t("经理交接说明")}</strong><ul>${findings}</ul>
      <strong class="completion-review-criteria-title">${$t("任务验收标准")}</strong>${criteria}
      <small>${$t("{0} 项已接纳交付快照 · {1} 条原任务要求", [acceptance.artifactCount, acceptance.criteria.length])}</small>
    </section>
    <label class="ack-row"><input type="checkbox" id="ack-completion" /> ${$t("我已阅读复核结论，并已核对需要的交付快照。")}</label>
    <div class="form-actions">
      <button type="button" class="ghost-button" data-close-modal>${$t("返回核验")}</button>
      <button type="button" class="primary-button" id="confirm-completion" disabled>${$t("确认完成")}</button>
    </div>`);
    const button = $("#confirm-completion");
    $("#ack-completion").addEventListener("change", (event) => { button.disabled = !event.target.checked; });
    button.addEventListener("click", async () => {
      button.disabled = true;
      const inboxTaskId = state.currentView === 'inbox' ? state.inboxSelection : null;
      try {
        await api(`/api/runs/${runId}/confirm-completion`, { method: "POST", body: "{}" });
        if (inboxTaskId && state.currentView === 'inbox' && state.inboxView !== 'recent' && state.inboxSelection === inboxTaskId) advanceInbox(inboxTaskId);
        closeModal();
        await refresh({ quiet: true });
        if (state.currentView === 'inbox') { await refreshInbox(); renderInbox(); }
        else await loadWorkspace(runId);
        toast($t("已由你确认任务完成"));
      } catch (error) {
        button.disabled = false;
        toast(error.message, true);
      }
    });
  }
  /** Request the next scheduled retry immediately. */
  async function retryScheduledWorkspace(runId) {
    try {
      const result = await api(`/api/runs/${runId}/retry-now`, { method: "POST", body: "{}" });
      toast($t("已请求立即重试 {0} 项调用；失败 Trace 已保留。", [result.dispatchIds.length]));
      if (state.selectedRunId === runId) await loadWorkspace(runId);
    } catch (error) { toast(error.message, true); }
  }
  /** Request recovery for the failed workflow node. */
  async function retryFailedWorkspace(runId, workflowNodeId) {
    try {
      await api(`/api/runs/${runId}/retry-failed-node`, { method: "POST", body: JSON.stringify({ workflowNodeId }) });
      toast($t("已请求原员工继续失败投递；原会话与历史证据已保留。"));
      await refresh({ quiet: true });
      if (state.selectedRunId === runId) await loadWorkspace(runId);
    } catch (error) { toast(error.message, true); }
  }
  /** Request recovery for the failed orchestration step. */
  async function retryFailedOrchestration(runId) {
    try {
      await api(`/api/runs/${runId}/retry-orchestration`, { method: "POST", body: "{}" });
      toast($t("已请求重新准备运行环境并继续原投递。"));
      await refresh({ quiet: true });
      if (state.selectedRunId === runId) await loadWorkspace(runId);
    } catch (error) { toast(error.message, true); }
  }
  /** Confirm deletion using the recorded task and Run facts. */
  function openDeleteTaskModal(taskId) {
    const task = state.tasks.find((item) => item.id === taskId);
    if (!task) return;
    const runs = state.runs.filter((item) => item.taskId === taskId || item.task?.id === taskId);
    if (task.deletionBlockedBy) {
      toast(task.deletionBlockedBy === "active_inquiries" ? $t("答疑进行中，请等待答复完成后重试删除。") : $t("存在活跃 Run，不能删除 Task。"), true);
      return;
    }
    const artifactCount = runs.reduce((total, item) => total + (item.artifactCount || 0), 0);
    openModal(html`
    <h2>${$t("删除任务")}</h2>
    <p class="modal-intro">${$t("将永久删除「{0}」及其 {1} 个 Run{2}。这只适用于没有活跃 Run 或未结束答疑的任务。", [task.title, runs.length, artifactCount ? $t("、{0} 项已接纳交付快照", [artifactCount]) : ""])}</p>
    <ul class="confirm-list">
      <li>${$t("Task、Run、Trace、Artifact、消息、Decision 和 Event 都会被移除")}</li>
      <li>${$t("同一 Run 的本地文件快照会被删除，无法恢复")}</li>
      <li>${$t("若本机文件系统暂时无法清理，快照会先被服务端隔离，Console 会明确提示后续清理")}</li>
      <li>${$t("不会取消或终止正在执行的本机 Agent；活跃 Run 或答疑进行中时根本不能删除")}</li>
    </ul>
    <label class="ack-row"><input id="delete-task-acknowledged" type="checkbox" />${$t("我理解这会永久删除本地交付与审计记录")}</label>
    <div class="form-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button><button type="button" class="danger-button" id="confirm-delete-task" disabled>${$t(
      "永久删除任务")}</button></div>`);
    const acknowledgement = $("#delete-task-acknowledged"), confirmButton = $("#confirm-delete-task");
    acknowledgement.addEventListener("change", () => { confirmButton.disabled = !acknowledgement.checked; });
    confirmButton.addEventListener("click", async () => {
      try {
        const result = await api(`/api/tasks/${taskId}`, { method: "DELETE" });
        closeModal();
        if (runs.some((item) => item.id === state.selectedRunId)) {
          state.selectedRunId = null;
          state.selectedAgentId = null;
          state.workspace = null;
          setView("tasks", { replace: true, taskArchiveView: false });
        }
        toast(result.runFileCleanup === "pending" ? $t("任务记录已删除；本地快照已隔离，服务将在下次启动时继续清理。") : $t("任务及其本地运行记录已删除。"));
        await refresh({ quiet: true });
      } catch (error) { toast(error.message, true); }
    });
  }
  /** Show the Run termination confirmation and submit the decision. */
  function openTerminateModal(runId) {
    const run = state.workspace?.run?.id === runId ? state.workspace.run : state.runs.find((item) => item.id === runId);
    const title = run?.task?.title || runId;
    openModal(html`
    <h2>${$t("终止执行")}</h2>
    <p class="modal-intro">${$t("「{0}」正在被终止。这是一个不可恢复的破坏性操作：", [title])}</p>
    <ul class="confirm-list">
      <li>${$t("立即终止正在运行的本机 Agent 进程")}</li>
      <li>${$t("将本次 Run 标记为已终止，并取消尚未完成的协作投递")}</li>
      <li>${$t("已接收的 Trace、Artifact、消息与终止审计记录会保留，可继续查看")}</li>
    </ul>
    <label class="ack-row"><input type="checkbox" id="ack-terminate" /> ${$t("我理解此操作不可恢复")}</label>
    <div class="form-actions">
      <button type="button" class="ghost-button" data-close-modal>${$t("再想想")}</button>
      <button type="button" class="danger-button" id="confirm-terminate" disabled style="opacity:.5">${$t("确认终止")}</button>
    </div>`);
    $("#ack-terminate").addEventListener("change", (event) => {
      const button = $("#confirm-terminate");
      button.disabled = !event.target.checked;
      button.style.opacity = event.target.checked ? "1" : ".5";
    });
    $("#confirm-terminate").addEventListener("click", async () => {
      try {
        await api(`/api/runs/${runId}/terminate`, { method: "POST", body: JSON.stringify({ reason: "用户在任务空间终止" }) });
        closeModal();
        toast($t("Run 已终止；协作记录保留了终止事实，已接收的交付仍可查看。"));
        await refresh({ quiet: true });
        await loadWorkspace(runId);
      } catch (error) { toast(error.message, true); }
    });
  }

  /** Pause the selected Run and refresh its workspace. */
  async function pauseWorkspaceRun(runId) {
    try {
      await api(`/api/runs/${runId}/pause`, { method: "POST", body: JSON.stringify({ reason: "用户在任务空间暂停" }) });
      toast($t("Run 已暂停；所有本机角色执行已停止，未完成节点可继续。"));
      await refresh({ quiet: true });
      await loadWorkspace(runId);
    } catch (error) { toast(error.message, true); }
  }

  /** Resume the selected Run and refresh its workspace. */
  async function resumeWorkspaceRun(runId) {
    try {
      await api(`/api/runs/${runId}/resume`, { method: "POST" });
      toast($t("Run 已继续；项目经理正在依据当前状态重新评估。"));
      await refresh({ quiet: true });
      await loadWorkspace(runId);
    } catch (error) { toast(error.message, true); }
  }

  return { runTask, editTaskDraft, sendInstruction, openCompletionModal, retryScheduledWorkspace, retryFailedWorkspace, retryFailedOrchestration, openDeleteTaskModal, openTerminateModal,
    pauseWorkspaceRun, resumeWorkspaceRun };
}
