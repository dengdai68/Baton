import { html, setHtml } from "../html.mjs";
// Task filters, status groups and results for current and archived tasks.
import { $t, $tm } from "/client/i18n.mjs";
import { paginate, paginationMarkup } from "../pagination.mjs";
import { closeFloatingLists } from "../floating-list.mjs";
import { autoRetryLabel, STATUS_TEXT as statusText, formatExactTime as exactTime, formatRelativeTime as timeAgo, taskActionLabel, taskNeedsAttention,
  workflowDisplay } from "/client/console-projections.mjs";
import { state, runOfTask } from "./state.mjs";
import { projectLabel, projectName, renderProjects } from "./projects.mjs";
import { $, $$, statusTone, statusShape, pill, roleColor, initialsOf, setTitleCount, actionMenu } from "./components.mjs";
import { inboxStatusIcon } from "./inbox.mjs";

/* ---------- 任务中心 ---------- */
/** Show the current roster without depending on a separate catalog request. */
function taskMemberAvatars(members = [], limit) {
  const hidden = members.slice(limit);
  const names = hidden.map(agent => agent.name).join('、');
  return html`${members.slice(0, limit).map(agent => html`<span class="stack-avatar ${roleColor(agent)}" title="${agent.name}">${initialsOf(agent)}</span>`)}${hidden.length
    ? html`<span class="stack-avatar color-system" tabindex="0" title="${names}" aria-label="${names}">+${hidden.length}</span>` : ''}`;
}

/** Match a task status against the selected composite filter. */
function taskMatchesChip(status, chip) {
  if (chip === 'attention') return taskNeedsAttention(status);
  if (chip === 'active') return ['planning', 'running', 'review'].includes(status);
  if (chip === 'done') return ['done', 'completed'].includes(status);
  return chip === 'all' || status === chip;
}

/** Order task status groups before client-side pagination. */
function taskGroupOrder(status) {
  if (status === 'paused') return 2;
  if (taskNeedsAttention(status)) return 0;
  if (['planning','running','review'].includes(status)) return 1;
  return status === 'backlog' ? 3 : 4;
}

/** Describe the current action or scheduled retry in a task row. */
function taskRowStatus(task, run) {
  const labels = { awaiting_human:$t("等待你的澄清"), awaiting_acceptance:$t("待你验收"), failed:$t("错误中断"), blocked:$t("错误中断"), backlog:$t("尚未开始"), done:$t("你已确认完成"), completed:$t("你已确认完成") };
  const label = (run?.idlePatrolStopped && $t("已挂起 · 等待新指令")) || autoRetryLabel(task.autoRetry) || labels[task.status] || statusText[task.status] || task.status;
  // Directory Run summaries may contain only IDs/status. Never invent details.
  const detail = ['failed', 'blocked'].includes(task.status) ? $tm(run?.failure?.message) : '';
  return html`<span>${label}</span>${detail ? html`<span class="task-step-detail"> · ${detail}</span>` : ''}`;
}

/** Render active task groups or the archived task table. */
function renderTasks() {
  closeFloatingLists($("#tasks-table"));
  const archiveView = state.taskArchiveView;
  const pageKey = archiveView ? "archive" : "tasks", loading = state.directoryStatus?.[pageKey];
  const directoryReady = Boolean(state.directoryPages?.[pageKey]);
  const candidates = state.taskCandidates || state.tasks.filter(task => !task.archivedAt);
  renderProjects();
  setHtml($("#tasks-heading"), html`${archiveView
    ? html`<div><h2>${$t("归档历史")}</h2><p>${$t("归档的任务保留完整记录，可以恢复到任务中心或删除。")}</p></div>`
    : html`<div><h2>${$t("任务")}<span class="tb-count">${candidates.length}</span></h2><p>${$t("创建任务、跟进协作与交接，并在这里确认交付。需要你处理的事项始终排在最前。")}</p></div>`}`);
  // Keep the form mounted so live refreshes preserve input, selection and focus.
  const mountSearch = !$("#task-search-form");
  if (mountSearch) {
    const search = state.taskSearch || {};
    setHtml($("#task-filter-bar"), html`<form id="task-search-form" class="task-search-form" role="search" aria-label="${$t("搜索任务")}">
      <div class="task-chips" role="group" aria-label="${$t("任务快捷视图")}"></div>
      <label class="task-search-name"><span class="sr-only">${$t("任务名称")}</span><input type="search" name="name" placeholder="${$t("筛选任务名称")}" value="${search.name ||
        ""}" /><kbd aria-hidden="true">/</kbd></label>
      <div class="task-filter-control"><button type="button" class="ghost-button" data-task-filters aria-expanded="false" aria-controls="task-filter-panel"><svg width="14" height="14"
        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>${$t("筛选")}</button>
        <div id="task-filter-panel" class="task-filter-panel" hidden>
          <label>${$t("任务状态")}<select name="status"><option value="all">${$t("全部状态")}</option>${["backlog", "active", "awaiting_human", "awaiting_acceptance", "paused", "interrupted", "done", "cancelled"].map(id =>
        html`<option value="${id}" ${search.status === id ? 'selected' : ''}>${statusText[id === "active" ? "running" : id === "interrupted" ? "failed" : id]}</option>`)}</select></label>
          <label>${$t("工作流@@field")}<select name="workflow"><option value="all">${$t("全部工作流")}</option></select></label>
        </div>
      </div>
    </form>`);
  }
  const chips = [['all',$t("全部")], ['attention',$t("待我处理")], ['active',$t("进行中")], ['backlog',$t("草稿")], ['done',$t("已完成")]];
  const chipMarkup = html`${chips.map(([id,label]) => html`<button type="button" class="task-chip" data-task-chip="${id}" aria-pressed="${String(!archiveView && (state.taskChip || 'all') ===
    id)}">${label} <span class="task-chip-count">${!directoryReady && loading ? '—' : candidates.filter(task => taskMatchesChip(task.status,
    id)).length}</span></button>`)}<button type="button" class="task-chip" data-task-center-page="${archiveView ? 'current' : 'archive'}" aria-pressed="${String(Boolean(archiveView))}">${archiveView
      ? $t("返回任务") : html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="5"
        rx="1"/><path d="M5 9v10h14V9M10 13h4"/></svg> ${$t("归档")}`}</button>`;
  const chipHost = $('#task-search-form .task-chips');
  if (chipHost.innerHTML !== String(chipMarkup)) {
    const focusedChip = $('#task-search-form .task-chip:focus')?.dataset.taskChip;
    setHtml(chipHost, chipMarkup);
    if (focusedChip) $(`[data-task-chip="${focusedChip}"]`)?.focus();
  }
  const workflowSelect = $("#task-search-form select[name=workflow]");
  const workflowNames = new Map([...(state.catalogReferences?.workflowTemplates||state.workflowTemplates),...(state.catalogReferences?.taskWorkflows||[])].map(item => [item.id, item.name]));
  for (const task of state.tasks) if (task.workflowTemplateId && !workflowNames.has(task.workflowTemplateId)) {
    workflowNames.set(task.workflowTemplateId, task.workflowSnapshot?.name || task.workflowTemplateId);
  }
  const workflowOptions = html`<option value="all">${$t("全部工作流")}</option>${[...workflowNames].map(([id, name]) => html`<option value="${id}">${name}</option>`)}`;
  if (workflowSelect.innerHTML !== String(workflowOptions)) {
    const selection = mountSearch ? state.taskSearch.workflow : workflowSelect.value;
    setHtml(workflowSelect, workflowOptions);
    workflowSelect.value = workflowNames.has(selection) ? selection : "all";
  }
  const actionMarkup = html`${!archiveView && state.projectDirectory?.projects.some(p=>p.id===state.taskProject && !p.archivedAt)
    ? html`<button class="header-icon-action" data-add-existing title="${$t("添加已有任务")}" aria-label="${$t("添加已有任务")}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 12h14m-6-6 6 6-6 6m10-14v16"/></svg></button>` : ''}<div class="task-layout-switch" role="group" aria-label="${$t("任务布局")}"><button type="button" class="small-button" data-task-layout="list" aria-label="${$t(
    "列表")}" title="${$t("列表")}" aria-pressed="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"
    aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg></button><button type="button" class="small-button" data-task-layout="board" aria-label="${$t(
    "看板")}" title="${$t("看板")}" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="3"
    width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="12" rx="1"/></svg></button></div><button type="button" class="header-icon-action create-icon" data-action="new-task" title="${$t("新建任务")}" aria-label="${$t("新建任务")}"></button>`;
  const actionHost = $('#task-header-actions');
  if (actionHost.taskActions !== String(actionMarkup)) {
    setHtml(actionHost, actionMarkup);
    actionHost.taskActions = String(actionMarkup);
  }
  const page = state.directoryPages?.[pageKey] || paginate([],1);
  if(!directoryReady && loading) {
    setTitleCount('tasks',NaN);
    setHtml($('#tasks-table'), html`${loading.error ? html`<div class="directory-empty" role="alert"><strong>${$t("任务读取失败")}</strong>${loading.error}<button class="small-button"
      data-retry-directory>${$t("重试")}</button></div>` : html`<div class="directory-empty is-loading" role="status" aria-busy="true"><strong>${$t("正在读取任务")}</strong>${$t(
        "任务状态与列表正在加载。")}</div>`}`);
    return;
  }
  state.listPages[pageKey] = page.page;
  setTitleCount('tasks', archiveView ? page.total : candidates.length);
 const layout = state.taskLayout || 'list';
 $$('.task-layout-switch button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.taskLayout===layout)));
 if (!page.items.length) {
   setHtml($('#tasks-table'), html`<div class="directory-empty" role="status"><strong>${$t("没有匹配的任务")}</strong>${archiveView ? $t("请调整筛选条件，或清空任务名称查看归档任务。") : $t("请调整筛选条件，或清空任务名称查看全部任务。")}</div>`);
   return;
 }
 if(!archiveView && layout==='board') {
   const groups=[[$t("草稿"),'backlog',task=>task.status==='backlog'],[$t("进行中"),'running',task=>['planning','running','review','paused'].includes(task.status)],[$t("待我处理"),'awaiting_human',
     task=>task.status!=='paused'&&taskNeedsAttention(task.status)],[$t("已完成"),'done',task=>['done','completed','cancelled'].includes(task.status)]];
   setHtml($('#tasks-table'), html`<div class="task-board">${groups.map(([label,status,
     match])=>html`<section><h3>${inboxStatusIcon(status)}${label} <small>${page.items.filter(match).length}</small></h3>${page.items.filter(match).length ? page.items.filter(match).map(task=>{
     const boardStatus = (runOfTask(task.id)?.idlePatrolStopped && $t("已挂起 · 等待新指令")) || autoRetryLabel(task.autoRetry) || statusText[task.status] || task.status;
     const action = task.status === 'backlog' ? 'data-edit-task' : 'data-open-task';
     const avatars = taskMemberAvatars(task.members, 4);
     const status = ['backlog','done','completed'].includes(task.status) ? html`<span class="task-row-members">${avatars}</span>`
       : html`<span class="board-task-status" data-status-tone="${statusTone(task.status)}">${inboxStatusIcon(task.status)}${boardStatus}</span>`;
     return html`<article class="board-task" data-board-task="${task.id}">${!state.taskProject && task.projectId ? html`<span class="task-workflow">${projectName(task.projectId)}</span> ` : ""}<span class="task-workflow">${workflowDisplay(task.workflowSnapshot)?.name || $t("默认协作")}</span>
       <h4><button class="text-action" ${action}="${task.id}">${task.title}</button></h4>
       <div class="board-task-footer">${status}<time title="${exactTime(task.updatedAt)}">${timeAgo(task.updatedAt)}</time></div></article>`;
   }) : html`<p class="field-hint">${$t("本页暂无任务")}</p>`}</section>`)}</div>${paginationMarkup(page,pageKey)}`);
   return;
 }
 if (!archiveView) {
   const groups = [
     ['pinned',$t("已置顶"),'running',task => Boolean(task.pinnedAt)],
     ['attention',$t("待我处理"),'awaiting_human',task => task.status !== 'paused' && taskNeedsAttention(task.status)],
     ['active',$t("进行中"),'running',task => ['planning','running','review'].includes(task.status)],
     ['paused',$t("已暂停"),'paused',task => task.status === 'paused'],
     ['backlog',$t("草稿"),'backlog',task => task.status === 'backlog'],
     ['done',$t("已完成"),'done',task => ['done','completed','cancelled'].includes(task.status)],
   ];
   setHtml($('#tasks-table'), html`<div class="task-list">${groups.map(([id,label,status,match]) => {
     const tasks = page.items.filter(task => (id === 'pinned' || !task.pinnedAt) && match(task));
     if (!tasks.length) return '';
     return html`<section class="task-list-group" aria-label="${label}" data-task-group="${id}"><h3 class="task-group-heading"><span class="task-state-icon" data-status-tone="${statusTone(
       status)}" aria-hidden="true">${statusShape(status)}</span>${label}<span class="task-group-count">${tasks.length}</span>${id === 'attention' ? html`<span class="task-group-hint">${$t(
       "回答澄清、验收交付或处理中断")}</span>` : ''}</h3>${tasks.map(task => {
       const run = runOfTask(task.id), editable = task.status === 'backlog' && !run;
       const title = html`<button class="task-title-link" ${editable ? html`data-edit-task="${task.id}"` : html`data-open-task="${task.id}"`} title="${task.title}">${task.title}</button>`;
       const workflow = workflowDisplay(task.workflowSnapshot)?.name || task.workflowTemplateId;
       const project = !state.taskProject && task.projectId ? projectLabel(task.projectId) : null;
       const menu = html`<button class="small-button" data-move-task="${task.id}">${$t("移动到项目")}</button><button class="small-button" data-task-pin="${task.id}" data-pinned="${String(Boolean(task.pinnedAt))}">${task.pinnedAt ? $t("取消置顶") : $t("置顶")}</button>${editable ?
         html`<button class="small-button" data-edit-task="${task.id}">${$t("编辑")}</button>` : ''}${task.status === 'done'
           ? html`<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : ''}${task.deletionBlockedBy === null ? html`<button class="small-button danger"
             data-delete-task="${task.id}">${$t("删除任务")}</button>` : ''}`;
       const next = task.status === 'backlog' ? html`<button class="small-button" data-run-task="${task.id}">${$t("启动")}</button>` : task.status === 'done'
         ? html`<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : run ? html`<button class="small-button" data-open-task="${task.id}">${taskActionLabel(
         task.status)}</button>` : '';
       return html`<article class="task-row" data-task-id="${task.id}"><span class="task-state-icon" data-status-tone="${statusTone(task.status)}" title="${statusText[task.status] ||
         task.status}" aria-hidden="true">${statusShape(task.status)}</span><div class="task-row-title">${title}<span class="task-workflow" title="${[project,workflow].filter(Boolean).join(" · ")}">${project ? projectName(task.projectId) : workflow || '—'}</span></div><div class="task-row-step" data-status-tone="${statusTone(task.status)}">${taskRowStatus(task,
         run)}</div><div class="task-row-members">${taskMemberAvatars(task.members, 5)}</div><time
         class="task-row-time" title="${exactTime(task.updatedAt)}">${timeAgo(task.updatedAt)}</time><div class="task-row-actions" data-status-tone="${statusTone(task.status)}">${next}${
         task.deletionBlockedBy === 'active_inquiries' ? html`<span class="task-deletion-notice" title="${$t(
           "请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : ''}${actionMenu(menu,$t("任务更多操作"))}</div></article>`;
     })}</section>`;
   })}</div>${paginationMarkup(page,pageKey)}`);
   return;
 }
 setHtml($("#tasks-table"), html`<table class="table task-inventory"><colgroup><col class="col-task" /><col class="col-workflow" /><col class="col-status" /><col class="col-updated" /><col
   class="col-actions" /></colgroup><thead><tr>
      <th>${$t("任务名称")}</th><th>${$t("工作流@@field")}</th><th>${$t("状态")}</th><th>${archiveView ? $t("归档时间") : $t("更新@@time")}</th><th style="text-align:right">${$t("操作")}</th>
    </tr></thead><tbody>
    ${page.items.map((task) => {
      const run = runOfTask(task.id);
      const editable = task.status === 'backlog' && !run;
      const canDelete = task.deletionBlockedBy === null;
      const openAction = task.status === "backlog"
        ? html`<button class="small-button" data-run-task="${task.id}">${$t("启动")}</button>` : "";
      const editAction = editable ? html`<button class="small-button" data-edit-task="${task.id}">${$t("编辑")}</button>` : '';
      const deleteAction = canDelete ? html`<button class="small-button danger" data-delete-task="${task.id}">${$t("删除任务")}</button>` : "";
      const deletionNotice = task.deletionBlockedBy === "active_inquiries" ? html`<span class="task-deletion-notice" title="${$t("请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : "";
      const secondary = archiveView
        ? html`<button class="small-button" data-unarchive-task="${task.id}">${$t("恢复任务")}</button>${deleteAction}`
        : html`${task.status === "done" ? html`<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : ""}${deleteAction}`;
      const nextAction = openAction || (run ? html`<button class="small-button" data-open-task="${task.id}">${taskActionLabel(task.status)}</button>` : '');
      const action = html`${nextAction}${deletionNotice}${actionMenu(html`${editAction}${secondary}`, $t("任务更多操作"))}`;
      return html`<tr>
        <td>${run ? html`<button class="table-title task-title-link" data-open-task="${task.id}" title="${task.title}">${task.title}</button>` : editable
          ? html`<button class="table-title task-title-link" data-edit-task="${task.id}" title="${task.title}">${task.title}</button>` : html`<span class="table-title">${task.title}</span>`}</td>
        <td class="task-workflow">${workflowDisplay(task.workflowSnapshot)?.name || task.workflowTemplateId || "—"}</td>
        <td>${pill(task.status)}</td>
        <td class="task-updated" title="${archiveView ? exactTime(task.archivedAt) : exactTime(task.updatedAt)}">${archiveView ? exactTime(task.archivedAt) : timeAgo(task.updatedAt)}</td>
        <td><div class="table-actions">${action}</div></td>
      </tr>`;
    })}</tbody></table>${paginationMarkup(page, pageKey)}`);
}

export { taskMatchesChip, taskGroupOrder, renderTasks };
