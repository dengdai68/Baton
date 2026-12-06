// Attention queues, progressive previews, exact replies and recent answers.
import { $t, $tm } from "/client/i18n.mjs";
import { STATUS_TEXT as statusText, TASK_ATTENTION_STATUSES, formatExactTime as exactTime, formatRelativeTime as timeAgo, workflowDisplay } from "/client/console-projections.mjs";
import { state } from "./state.mjs";
import { acceptanceReview } from "./recovery.mjs";
import { $, toast, esc, statusTone, statusShape, pill, roleColor, initialsOf, acceptanceCriteriaMarkup, renderTitleCount, setTitleCount } from "./components.mjs";
import { api } from "./api.mjs";

const inboxLabels = {
  awaiting_human: $t("等待你的澄清"),
  awaiting_acceptance: $t("待你验收"),
  failed: $t("执行中断"),
  paused: $t("已暂停"),
  blocked: $t("等待恢复")
};
const inboxGroups = TASK_ATTENTION_STATUSES.map(status => [status, inboxLabels[status]]);
let inboxRequest = 0, inboxPreviewRequest = 0, inboxDetailRunning = false, inboxDetailAgain = false;
const inboxDrafts = new Map(), inboxAnswered = new Map();
/** Select pending status groups or the recent answers group. */
function inboxVisibleGroups() { return state.inboxView === 'recent' ? [['done',$t("最近已处理")]] : inboxGroups; }
/** Flatten the visible inbox groups in navigation order. */
function inboxTasks() { return inboxVisibleGroups().flatMap(([status]) => state.inboxResults?.[status]?.tasks || []); }
/** Select the next task after the current one has been handled. */
function advanceInbox(taskId) {
  const tasks = inboxTasks(), index = tasks.findIndex(task => task.id === taskId);
  const following = index < 0 ? tasks : [...tasks.slice(index+1), ...tasks.slice(0,index)];
  state.inboxReceipt = null;
  state.inboxSelection = following[0]?.id || null;
}
/** Project the actionable question, failure or acceptance details for a task. */
function inboxFacts(task, workspace = state.inboxDetails?.[task.id]) {
  const run = workspace?.run, question = workspace?.pendingQuestions?.find(item => item.recipient?.type === 'human');
  const agent = run?.participants?.find(item => item.id === question?.sender?.id) || question?.sender;
  const failedTrace = workspace?.traces?.filter(item => item.status === 'failed').at(-1);
  const failedAgent = run?.participants?.find(item => item.id === failedTrace?.agentId);
  const error = $tm(run?.failure?.message || failedTrace?.error?.message || failedTrace?.error || '');
  const reason = $tm(run?.blockedReason || run?.pauseReason || '');
  const description = task.inboxAnsweredAt ? $t("你已回答") : ({
    awaiting_human: question ? $t("{0} 向你提问", [agent?.name || $t("任务成员")]) : $t("等待你的澄清"),
    awaiting_acceptance: $t("{0} 提交了验收", [run?.manager?.name || $t("项目经理")]),
    failed: failedAgent ? $t("{0} 执行失败", [failedAgent.name]) : $t("执行失败"),
    paused: reason || $t("任务已暂停"), blocked: reason || $t("等待恢复"), done: $t("你确认了完成"),
  })[task.status] || statusText[task.status];
  const summary = task.inboxAnsweredAt ? task.inboxAnswer : question?.content || error || run?.acceptanceRequest?.summary || reason || task.objective || '';
  return {run, question, agent, error, reason, description, summary};
}
/** Page the inbox groups and progressively refresh changed task previews. */
async function refreshInbox() {
  const request = ++inboxRequest, view = state.inboxView || 'pending', groups = inboxVisibleGroups();
  state.inboxLoading = !state.inboxResults || state.inboxLoadedView !== view;
  if (state.inboxLoading) renderInbox();
  const current = () => request === inboxRequest && state.currentView === 'inbox' && (state.inboxView || 'pending') === view;
  const previous = JSON.stringify([state.inboxResults,state.inboxErrors,state.inboxDetails]);
  const results = await Promise.allSettled(groups.map(async ([status]) => [status, await api('/api/tasks?' + new URLSearchParams({status,archived:'false',page:String(status === 'done'
    ? 1 : state.inboxPages?.[status] || 1),pageSize:'20'}))]));
  if (!current()) return;
  const next = {}, errors = {};
  results.forEach((result,index) => { if (result.status === 'fulfilled') next[result.value[0]] = result.value[1]; else errors[groups[index][0]] = result.reason.message; });
  if (view === 'recent' && next.done) {
    // No date filter exists in the task directory: retain its latest 20 completed tasks.
    const answered = [...inboxAnswered.values()].filter(task => new Date(task.inboxAnsweredAt).toDateString() === new Date().toDateString());
    const tasks = [...answered, ...next.done.tasks.filter(task => !answered.some(item => item.id === task.id))]
      .sort((a,b) => new Date(b.inboxAnsweredAt || b.updatedAt) - new Date(a.inboxAnsweredAt || a.updatedAt)).slice(0,20);
    next.done = {...next.done,tasks,total:tasks.length,totalPages:1};
  }
  // Directory rows are already confirmed facts. Paint them before their
  // independent compact details, retaining explicit loading in the preview.
  // Cached details survive unchanged rows: a poll only refetches rows whose
  // run, run status or task update changed, so an idle inbox costs five small
  // directory queries instead of one workspace read per visible task.
  const cachedDetails = state.inboxDetails || {}, details = {}, queue = [];
  for (const task of Object.values(next).flatMap(result => result.tasks)) {
    const run = task.runs?.[0];
    if (!run) continue;
    const signature = `${run.id}:${run.status}:${task.updatedAt}`;
    const cached = cachedDetails[task.id];
    // A failed read is cached briefly instead of retried on every poll.
    if (cached && !cached.loading && cached.signature === signature && (!cached.error || Date.now() - cached.errorAt < 30000)) { details[task.id] = cached; continue; }
    details[task.id] = { loading: true, signature };
    queue.push({ task, signature });
  }
  state.inboxResults = next; state.inboxErrors = errors; state.inboxDetails = details;
  state.inboxLoading = false; state.inboxLoadedView = view;
  renderInbox();
  const changed = previous !== JSON.stringify([next,errors,details]);
  if (!current()) return changed;
  if (!queue.length) return changed;
  if (inboxDetailRunning) { inboxDetailAgain = true; return changed; }
  inboxDetailRunning = true;
  let paintQueued = false;
  const paintDetails = () => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => { paintQueued = false; if (current()) renderInbox(); });
  };
  // Keep detail reads bounded to the visible pages and four concurrent requests.
  void (async () => {
    try {
      await Promise.all(Array.from({length:Math.min(4,queue.length)}, async () => {
        while (queue.length && current()) {
          const { task, signature } = queue.shift(), run = task.runs[0];
          let detail;
          try { detail = await api(`/api/runs/${encodeURIComponent(run.id)}/workspace?view=compact`); }
          catch (error) { detail = {error:error.message}; }
          if (!current()) return;
          if (state.inboxDetails[task.id]?.loading && state.inboxDetails[task.id].signature === signature) state.inboxDetails[task.id] = detail.error ? { error: detail.error, signature,
            errorAt: Date.now() } : { ...detail, signature };
          paintDetails();
        }
      }));
    } finally {
      inboxDetailRunning = false;
      if (inboxDetailAgain) { inboxDetailAgain = false; void refreshInbox(); }
    }
  })();
  return changed;
}
/** Render the status mark shared by inbox and task rows. */
function inboxStatusIcon(status) {
  return `<span class="task-state-icon" data-status-tone="${statusTone(status)}" aria-hidden="true">${statusShape(status)}</span>`;
}
/** Paint status groups while preserving the active reply composer. */
function renderInbox() {
  const host = $('#inbox-content'), focusedId = document.activeElement?.dataset.inboxSelect;
  const chips = `<div class="inbox-chips" role="group" aria-label="${$t("待办视图")}">${[['pending',$t("待处理")],['recent',$t("最近已处理")]].map(([id,label]) => `<button class="inbox-chip" data-inbox-view="${
    id}" aria-pressed="${(state.inboxView || 'pending') === id}">${label}</button>`).join('')}</div>`;
  const header = $('#inbox-header-actions');
  if (header.innerHTML !== chips) header.innerHTML = chips;
  if (state.inboxLoading || !state.inboxResults) { host.innerHTML = `<div class="directory-empty" role="status">${$t("正在读取事项…")}</div>`; return; }
  const tasks = inboxTasks();
  const total = Object.values(state.inboxResults).reduce((sum, group) => sum + group.total, 0);
  const totalCount = $('#inbox-total-count');
  if (totalCount) { totalCount.textContent = String(total); totalCount.hidden = !total; }
  setTitleCount('inbox', total);
  renderTitleCount();
  if (!state.inboxReceipt && !tasks.some(task => task.id === state.inboxSelection)) state.inboxSelection = tasks[0]?.id;
  const list = inboxVisibleGroups().map(([status,label]) => {
    const result = state.inboxResults[status];
    if (state.inboxErrors[status]) return `<section><h3>${inboxStatusIcon(status)}${label}</h3><p role="alert">${esc(state.inboxErrors[status])}</p>` +
      `<button class="small-button" data-inbox-retry>${$t("重试")}</button></section>`;
    if (!result?.tasks.length) return '';
    return `<section><h3>${inboxStatusIcon(status)}${label}<span class="inbox-group-count">${result.total}</span></h3>${result.tasks.map(task => {
      const facts = inboxFacts(task), agent = facts.agent;
      return `<button class="inbox-item ${state.inboxSelection === task.id ? 'selected' : ''}" data-inbox-select="${esc(task.id)}" aria-pressed="${state.inboxSelection === task.id}">${inboxStatusIcon(
        task.inboxAnsweredAt ? 'done' : task.status)}` +
        `<strong>${esc(task.title)}</strong>` +
        `<time title="${esc(exactTime(task.inboxAnsweredAt || task.updatedAt))}">${timeAgo(task.inboxAnsweredAt || task.updatedAt)}</time>` +
        `<span class="inbox-item-description">${agent ? `<span class="stack-avatar ${esc(roleColor(agent))}" aria-hidden="true">${esc(initialsOf(agent))}</span>` : ''}${esc(facts.description)}` +
        `</span><span class="inbox-item-summary">${esc(facts.summary)}</span></button>`;
    }).join('')}${result.totalPages > 1 ? `<div class="inbox-pagination">` +
      `<button class="small-button" data-inbox-status="${status}" data-inbox-page="${result.page-1}" ${result.page === 1 ? 'disabled' : ''}>${$t("上一页")}` +
      `</button><span>${result.page} / ${result.totalPages}</span>` +
      `<button class="small-button" data-inbox-status="${status}" data-inbox-page="${result.page+1}" ${result.page >= result.totalPages ? 'disabled' : ''}>${$t("下一页")}` +
      `</button></div>` : ''}` +
      `</section>`;
  }).join('');
  if (!list && !state.inboxReceipt) {
    ++inboxPreviewRequest;
    host.innerHTML = `<div class="directory-empty"><strong>${state.inboxView === 'recent' ? $t("暂无最近处理记录") : $t("暂时没有待处理事项")}</strong>` +
      `<span>${state.inboxView === 'recent' ? $t("完成确认或回答问题后，可在这里回看。") : $t("需要你回答、验收或恢复时，任务会出现在这里。")}</span></div>`;
    return;
  }
  // Preserve the live composer DOM during polling, including IME, focus, selection and scroll.
  if (!host.querySelector('.inbox-layout')) host.innerHTML = `<div class="inbox-layout"><div class="inbox-list"></div><section class="inbox-preview" aria-label="${$t("事项详情")}">` +
    `<div id="inbox-preview-content"></div></section></div>`;
  host.querySelector('.inbox-list').innerHTML = list;
  if (focusedId) host.querySelector(`[data-inbox-select="${CSS.escape(focusedId)}"]`)?.focus({preventScroll:true});
  const task = state.inboxReceipt || tasks.find(item => item.id === state.inboxSelection);
  const key = JSON.stringify([task,state.inboxDetails?.[task?.id]]), target = $('#inbox-preview-content');
  if (task && target.dataset.key !== key) { target.dataset.key = key; void renderInboxPreview(task); }
  else if (!task) { ++inboxPreviewRequest; target.innerHTML = ''; }
}
/** Show the selected task's context, question or recorded outcome. */
async function renderInboxPreview(task) {
  const request = ++inboxPreviewRequest, target = $('#inbox-preview-content');
  const valid = () => request === inboxPreviewRequest && target.isConnected && state.currentView === 'inbox';
  if (target.dataset.taskId !== task.id) {
    target.dataset.taskId = task.id;
    target.innerHTML = `<div class="directory-empty" role="status" aria-busy="true">${$t("正在读取事项详情…")}</div>`;
  }
  try {
    const cached = state.inboxDetails?.[task.id];
    if (cached?.loading) {
      if (target.querySelector('[data-inbox-answer]')?.dataset.taskId === task.id) return;
      target.innerHTML = `<div class="directory-empty" role="status" aria-busy="true">${$t("正在读取事项详情…")}</div>`; return;
    }
    if (cached?.error) throw new Error(cached.error);
    const workspace = cached || (task.runs?.[0] ? await api(`/api/runs/${encodeURIComponent(task.runs[0].id)}/workspace?view=compact`) : {});
    if (!valid()) return;
    const {run,question,agent,error} = inboxFacts(task,workspace), answered = Boolean(task.inboxAnsweredAt);
    let body = '', answerMarkup = '', collaboration, answerContext, headline = task.title;
    if (run && question && !answered) {
      collaboration = await api(`/api/runs/${encodeURIComponent(run.id)}/collaboration?limit=100`);
      if (!valid()) return;
    }
    if (answered) {
      const original = task.inboxQuestion;
      body = `<div class="inbox-summary"><strong>${$t("任务内容")}</strong><p>${esc(run?.task?.objective || task.objective || $t("未记录任务内容。"))}</p>` +
        `</div>${task.inboxContext ? `<blockquote class="inbox-context"><strong>${$t("原始上下文")}</strong><p>${esc(task.inboxContext.content)}</p></blockquote>` : ''}` +
        `<h3>${$t("原问题")}</h3><p>${esc(original?.content || $t("此处理记录未保存原问题，可在任务工作区查看。"))}</p><h3>${$t("你的回答")}</h3><p>${esc(task.inboxAnswer || '')}</p>`;
    } else if (task.status === 'awaiting_human' && question) {
      const trace = workspace.traces?.find(item => item.id === question.traceId);
      const dispatch = workspace.dispatches?.find(item => item.waitingMessageId === question.id);
      const contextId = question.startMessageId || trace?.inputMessageId || dispatch?.sourceMessageId;
      const context = collaboration?.items?.find(item => item.id === contextId);
      answerContext = context;
      const name = agent?.name || $t("任务成员"), draftKey = `${run.id}:${question.id}`;
      headline = $t("{0} 需要你的澄清", [name]);
      const workflowNode = workflowDisplay(run.task?.workflowSnapshot)?.nodes?.find(item => item.id === question.workflowNodeId);
      const node = workflowNode?.title || workflowNode?.name || question.workflowNodeId || '';
      body = `<div class="inbox-breadcrumb"><span>${esc(node)}</span><time title="${esc(exactTime(question.createdAt))}">${timeAgo(question.createdAt)}` +
        `</time></div><blockquote class="inbox-context"><strong>${$t("上下文{0}", [context?.from ? ` · ${$t("{0} 的交接", [esc(context.from)])}` : ''])}` +
        `</strong><p>${esc(context?.content || $t("当前分页中没有该问题的原始上文，请打开任务工作区查看完整记录。"))}</p></blockquote><div class="inbox-question">` +
        `<span class="agent-card-avatar ${esc(roleColor(agent))}" aria-hidden="true">${esc(initialsOf(agent))}</span><div><strong>${esc(name)}` +
        `</strong><span class="field-hint"> ${$t("向你提问")}</span><p>${esc(question.content)}</p></div></div>`;
      answerMarkup = `<form class="inbox-answer" data-inbox-answer data-run-id="${esc(run.id)}" data-question-id="${esc(question.id)}" data-task-id="${esc(task.id)}">` +
        `<label class="sr-only" for="inbox-answer-text">${$t("回答 {0} 的问题", [esc(name)])}</label>` +
        `<textarea id="inbox-answer-text" name="content" rows="3" required placeholder="${$t("输入回答，发送后 {0} 会继续执行", [esc(name.split(' · ')[0])])}">${esc(inboxDrafts.get(draftKey) || '')}` +
        `</textarea><div class="inbox-answer-actions"><span class="field-hint">${$t("Enter 发送 · Shift + Enter 换行")}</span>` +
        `<button type="submit" class="primary-button">${$t("发送回答")}</button></div><p role="alert" data-inbox-answer-error hidden></p></form>`;
    } else if (task.status === 'awaiting_acceptance') {
      const acceptance = acceptanceReview(workspace);
      let files = '', fileError = '';
      if (run?.artifactCount) {
        try { const artifacts = await api(`/api/runs/${encodeURIComponent(run.id)}/artifacts?limit=20`); files = (artifacts.items || []).filter(item=>item.name).map(item=>
          `<button class="inbox-file-chip" data-inbox-artifact="${esc(item.id)}" data-run-id="${esc(run.id)}" title="${$t("查看已保存的交付快照")}">` +
          `<span class="file-kind">${esc((item.name.split('.').at(-1) || 'FILE').slice(0,4).toUpperCase())}</span>${esc(item.name)}</button>`).join('');
            if(artifacts.hasMore)files += `<button class="text-action" data-open-run="${esc(run.id)}">${$t("在任务工作区查看其余记录")}</button>`; }
        catch(error) { fileError = `<p role="alert">${$t("交付文件读取失败：{0}", [esc(error.message)])}</p>`; }
      }
      body = `<div class="inbox-summary"><strong>${$t("经理总结")}</strong><p>${esc(run?.acceptanceRequest?.summary || $t("请核对交付文件与原任务要求。"))}</p></div>` +
        `<h3>${$t("{0} 项交付文件", [run?.artifactFileCount ?? run?.artifactCount ?? 0])}</h3><div class="inbox-files">${files}${fileError}</div>` +
        `<details class="inbox-criteria"><summary>${$t("验收标准")}</summary>${acceptanceCriteriaMarkup(acceptance || {criteria:[]})}` +
        `</details>${run ? `<div class="inbox-review-actions">${acceptance?.verified ? `<button class="primary-button" data-inbox-confirm="${esc(run.id)}">${$t("确认完成")}</button>` : ''}` +
        `<button class="ghost-button" data-open-run="${esc(run.id)}">${$t("继续咨询")}</button></div>` : ''}`;
    } else if (task.status === 'failed') {
      body = `<h3>${$t("执行中断")}</h3><pre class="inbox-error">${esc(error || $t("没有记录错误原文，请查看任务控制台。"))}` +
        `</pre>${run ? `<button class="primary-button" data-open-run="${esc(run.id)}">${$t("查看恢复选项")}</button>` : ''}`;
    } else if (['paused','blocked'].includes(task.status)) {
      const timeline = run ? await api(`/api/runs/${encodeURIComponent(run.id)}/timeline?kind=run_paused,run_blocked&limit=1`) : {};
      const reason = timeline.items?.[0]?.summary;
      body = `<h3>${task.status === 'paused' ? $t("暂停原因") : $t("等待恢复")}</h3>` +
        `<p>${esc($tm(reason) || inboxFacts(task,workspace).reason || $t("请查看任务中的暂停或阻塞记录。"))}` +
        `</p>${run ? `<button class="primary-button" data-open-run="${esc(run.id)}">${$t("查看并继续")}</button>` : ''}`;
    } else body = `<div class="inbox-summary"><strong>${$t("任务内容")}</strong><p>${esc(run?.task?.objective || task.objective || $t("未记录任务内容。"))}</p></div>` +
      `<h3>${$t("处理结果")}</h3><p>${esc(run?.acceptanceRequest?.summary || run?.summary || $t("你已确认任务完成。"))}</p>`;
    if (!valid()) return;
    const activeDraft = target.querySelector('#inbox-answer-text');
    if (task.status === 'awaiting_human' && !answered && activeDraft && target.querySelector('[data-question-id]')?.dataset.questionId === question?.id) return;
    target.innerHTML = `<div class="inbox-preview-reading">${pill(answered ? 'done' : task.status)}<div class="inbox-task-heading"><h2>${esc(task.title)}` +
      `</h2>${run ? `<button class="text-action" data-open-run="${esc(run.id)}">${$t("打开任务工作区")}</button>` : `<button class="text-action" data-goto="tasks">${$t("前往任务中心")}</button>`}` +
      `</div>${headline !== task.title ? `<h3>${esc(headline)}</h3>` : ''}${body}</div>${answerMarkup}`;
    const form = target.querySelector('[data-inbox-answer]');
    if (form) {
      const input = form.querySelector('textarea'), key = `${run.id}:${question.id}`;
      form.inboxQuestion = question; form.inboxContext = answerContext;
      input.oninput = () => inboxDrafts.set(key,input.value);
      input.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault(); form.requestSubmit(form.querySelector('[type=submit]')); } };
      form.onsubmit = sendInboxAnswer;
    }
  } catch (error) { if (valid()) { delete target.dataset.key; target.innerHTML = `<p role="alert">${esc(error.message)}</p><button class="small-button" data-inbox-retry>${$t("重试")}</button>`; } }
}
/** Reply to the exact question and advance after the server accepts it. */
async function sendInboxAnswer(event) {
  event.preventDefault();
  const form = event.currentTarget, input = form.querySelector('textarea'), content = input.value.trim();
  if (!content || form.dataset.sending) return;
  const {runId,questionId,taskId} = form.dataset, task = inboxTasks().find(item => item.id === taskId);
  const question = form.inboxQuestion || state.inboxDetails?.[taskId]?.pendingQuestions?.find(item => item.id === questionId);
  form.dataset.sending = 'true'; input.readOnly = true; form.querySelectorAll('button').forEach(button => button.disabled = true);
  const errorBox = form.querySelector('[data-inbox-answer-error]'); errorBox.hidden = true;
  try {
    await api(`/api/runs/${encodeURIComponent(runId)}/messages`, {method:'POST',body:JSON.stringify({recipientAgentId:null,replyToMessageId:questionId,content,attachmentIds:[]})});
    inboxDrafts.delete(`${runId}:${questionId}`);
    if (task) inboxAnswered.set(taskId,{...task,inboxAnsweredAt:new Date().toISOString(),inboxAnswer:content,inboxQuestion:question,inboxContext:form.inboxContext});
    toast($t("回答已发送"));
    if (state.currentView !== 'inbox' || state.inboxSelection !== taskId || state.inboxView === 'recent') return;
    advanceInbox(taskId);
    await refreshInbox();
    if (state.currentView !== 'inbox') return;
    renderInbox();
  } catch (error) { if (form.isConnected) { errorBox.textContent = error.message; errorBox.hidden = false; } }
  finally { delete form.dataset.sending; input.readOnly = false; form.querySelectorAll('button').forEach(button => button.disabled = false); }
}

export { advanceInbox, refreshInbox, inboxStatusIcon, renderInbox };
