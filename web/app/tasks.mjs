import { skeleton, html, setHtml } from "../html.mjs";
// Task filters, status groups and results for current and archived tasks.
import { $t, $tm } from "/client/i18n.mjs";
import { paginate, paginationMarkup } from "../pagination.mjs";
import { closeFloatingLists } from "../floating-list.mjs";
import { autoRetryLabel, STATUS_TEXT as statusText, formatExactTime as exactTime, formatRelativeTime as timeAgo, taskActionLabel, taskNeedsAttention,
  workflowDisplay } from "/client/console-projections.mjs";
import { state, runOfTask } from "./state.mjs";
import { projectLabel, projectName, renderProjects } from "./projects.mjs";
import { $, $$, statusTone, statusShape, roleColor, initialsOf, setTitleCount, actionMenu } from "./components.mjs";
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

/** Describe the current action, original archived status or scheduled retry. */
function taskRowStatus(task, run, archived = false) {
  if (archived) return html`<span>${$t("已归档")}</span><span class="task-step-detail"> · ${$t("原状态：{0}", [statusText[task.status] || task.status])}</span>`;
  const labels = { awaiting_human:$t("等待你的澄清"), awaiting_acceptance:$t("待你验收"), failed:$t("错误中断"), blocked:$t("错误中断"), backlog:$t("尚未开始"), done:$t("你已确认完成"), completed:$t("你已确认完成") };
  const label = (run?.idlePatrolStopped && $t("已挂起 · 等待新指令")) || autoRetryLabel(task.autoRetry) || labels[task.status] || statusText[task.status] || task.status;
  // Directory Run summaries may contain only IDs/status. Never invent details.
  const detail = ['failed', 'blocked'].includes(task.status) ? $tm(run?.failure?.message) : '';
  return html`<span>${label}</span>${detail ? html`<span class="task-step-detail"> · ${detail}</span>` : ''}`;
}

/** Capture the exact task control before a directory refresh replaces its row. */
function captureTaskFocus(active = globalThis.document?.activeElement) {
  const control = active?.closest?.('button,a,summary,input');
  const row = control?.closest('#tasks-table [data-task-id], #tasks-table [data-board-task]');
  if (!row) return null;
  const controls = [...row.querySelectorAll('button,a,summary,input')];
  return { taskId: row.dataset.taskId || row.dataset.boardTask, board: Boolean(row.dataset.boardTask), index: controls.indexOf(control) };
}

/** Restore only a control that was already inside the task list; never reclaim outside focus. */
function restoreTaskFocus(snapshot) {
  if (!snapshot) return;
  const attribute = snapshot.board ? 'data-board-task' : 'data-task-id';
  const row = $(`#tasks-table [${attribute}="${snapshot.taskId}"]`);
  const control = row && [...row.querySelectorAll('button,a,summary,input')][snapshot.index];
  control?.focus({preventScroll:true});
}

/** Render one task directory with archived as a peer status filter. */
function renderTasks() {
  function workflowLabel(task) {
    const snapshot=workflowDisplay(task.workflowSnapshot);
    return [snapshot?.name||task.workflowTemplateId||$t("默认协作"),...(snapshot?.active||[]).map(n=>n.title+' · '+(n.status==='blocked'?$t("已阻塞"):$t("进行中")))].join(' · ');
  }

  const focusBefore = captureTaskFocus();
  closeFloatingLists($("#tasks-table"));
  const archiveView = state.taskChip === 'archived';
  const pageKey = archiveView ? "archive" : "tasks", loading = state.directoryStatus?.[pageKey];
  const directoryReady = Boolean(state.directoryPages?.[pageKey]);
  const page = state.directoryPages?.[pageKey] || paginate([],1);
  const candidates = state.taskCandidates || state.tasks.filter(task => !task.archivedAt);
  renderProjects();
  setHtml($("#tasks-heading"), html`<div><h2>${$t("任务")}<span class="tb-count">${archiveView ? page.total : candidates.length}</span></h2><p>${$t("创建任务、跟进协作与交接，并在这里确认交付。需要你处理的事项始终排在最前。")}</p></div>`);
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
          <label>${$t("任务状态")}<select name="status"><option value="all">${$t("全部状态")}</option>${["backlog", "active", "awaiting_human", "awaiting_acceptance", "paused", "interrupted", "done", "cancelled", "archived"].map(id =>
        html`<option value="${id}" ${search.status === id ? 'selected' : ''}>${id === "archived" ? $t("已归档") : statusText[id === "active" ? "running" : id === "interrupted" ? "failed" : id]}</option>`)}</select></label>
          <label>${$t("工作流@@field")}<select name="workflow"><option value="all">${$t("全部工作流")}</option></select></label>
        </div>
      </div>
    </form>`);
  }
  const chips = [['all',$t("全部")], ['attention',$t("待我处理")], ['active',$t("进行中")], ['backlog',$t("草稿")], ['done',$t("已完成")], ['archived',$t("已归档")]];
  const chipMarkup = html`${chips.map(([id,label]) => {
    const selected = (state.taskChip || 'all') === id;
    const count = id === 'archived' ? (archiveView && directoryReady ? page.total : null)
      : archiveView && !state.taskCandidates ? null : !directoryReady && loading && !archiveView ? '—' : candidates.filter(task => taskMatchesChip(task.status, id)).length;
    return html`<button type="button" class="task-chip" data-task-chip="${id}" aria-pressed="${String(selected)}">${id === 'archived' ? inboxStatusIcon('archived') : ''}${label}${count === null
      ? '' : html` <span class="task-chip-count">${count}</span>`}</button>`;
  })}`;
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
      "看板")}" title="${$t("看板")}" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"
      aria-hidden="true"><rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="12" rx="1"/></svg></button></div><button type="button" class="header-icon-action create-icon" data-action="new-task" title="${$t("新建任务")}" aria-label="${$t("新建任务")}"></button>`;
  const actionHost = $('#task-header-actions');
  if (actionHost.taskActions !== String(actionMarkup)) {
    setHtml(actionHost, actionMarkup);
    actionHost.taskActions = String(actionMarkup);
  }
  if(!directoryReady && loading) {
    setTitleCount('tasks',NaN);
    setHtml($('#tasks-table'), html`${loading.error ? html`<div class="directory-empty" role="alert"><strong>${$t("任务读取失败")}</strong>${loading.error}<button class="small-button"
      data-retry-directory>${$t("重试")}</button></div>` : skeleton($t("正在读取任务"),6)}`);
    restoreTaskFocus(focusBefore);
    return;
  }
  state.listPages[pageKey] = page.page;
  setTitleCount('tasks', archiveView ? page.total : candidates.length);
  const layout = state.taskLayout || 'list';
  $$('.task-layout-switch button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.taskLayout===layout)));
  if (!page.items.length) {
    const hasFilters = Boolean(state.taskSearch.name || state.taskSearch.workflow !== 'all' || state.taskSearch.status !== 'all' || (state.taskChip || 'all') !== 'all');
    const archiveOnly = archiveView && !state.taskSearch.name && state.taskSearch.workflow === 'all';
    setHtml($('#tasks-table'), html`<div class="directory-empty" role="status"><strong>${archiveView ? $t("没有归档任务") : $t("没有匹配的任务")}</strong>${archiveOnly
      ? $t("归档的任务保留完整记录，可以恢复到任务中心或删除。") : $t("请调整状态、工作流或搜索条件。")}${hasFilters ? html`<button type="button" class="small-button" data-clear-task-filters>${$t("清除筛选")}</button>` : ''}</div>`);
    restoreTaskFocus(focusBefore);
    return;
  }
  if(layout==='board') {
    const groups = archiveView ? [[$t("已归档"),'archived',()=>true]] : [[$t("草稿"),'backlog',task=>task.status==='backlog'],[$t("进行中"),'running',task=>['planning','running','review','paused'].includes(task.status)],[$t("待我处理"),'awaiting_human',
      task=>task.status!=='paused'&&taskNeedsAttention(task.status)],[$t("已完成"),'done',task=>['done','completed','cancelled'].includes(task.status)]];
    setHtml($('#tasks-table'), html`<div class="task-board">${groups.map(([label,status,
      match])=>html`<section><h3>${inboxStatusIcon(status)}${label} <small>${page.items.filter(match).length}</small></h3>${page.items.filter(match).length ? page.items.filter(match).map(task=>{
      const boardStatus = archiveView ? `${$t("已归档")} · ${statusText[task.status] || task.status}` : (runOfTask(task.id)?.idlePatrolStopped && $t("已挂起 · 等待新指令")) || autoRetryLabel(task.autoRetry) || statusText[task.status] || task.status;
      const action = !archiveView && task.status === 'backlog' ? 'data-edit-task' : 'data-open-task';
      const avatars = taskMemberAvatars(task.members, 4);
      const status = archiveView ? html`<span class="board-task-status" data-status-tone="neutral">${inboxStatusIcon('archived')}${boardStatus}</span>`
        : ['backlog','done','completed'].includes(task.status) ? html`<span class="task-row-members">${avatars}</span>`
          : html`<span class="board-task-status" data-status-tone="${statusTone(task.status)}">${inboxStatusIcon(task.status)}${boardStatus}</span>`;
      const timestamp = archiveView ? task.archivedAt : task.updatedAt;
      return html`<article class="board-task" data-board-task="${task.id}">${!state.taskProject && task.projectId ? html`<span class="task-workflow">${projectName(task.projectId)}</span> ` : ""}<span class="task-workflow">${workflowLabel(task)}</span>
        <h4><button class="text-action" ${action}="${task.id}" title="${task.title}">${task.title}</button></h4>
        <div class="board-task-footer">${status}<time title="${exactTime(timestamp)}">${archiveView ? exactTime(timestamp) : timeAgo(timestamp)}</time>${archiveView ? html`<button class="small-button" data-unarchive-task="${task.id}">${$t("恢复任务")}</button>` : ''}</div></article>`;
    }) : html`<p class="field-hint">${$t("本页暂无任务")}</p>`}</section>`)}</div>${paginationMarkup(page,pageKey)}`);
    restoreTaskFocus(focusBefore);
    return;
  }
  const groups = archiveView ? [['archived',$t("已归档"),'archived',()=>true]] : [
    ['pinned',$t("已置顶"),'running',task => Boolean(task.pinnedAt)],
    ['attention',$t("待我处理"),'awaiting_human',task => task.status !== 'paused' && taskNeedsAttention(task.status)],
    ['active',$t("进行中"),'running',task => ['planning','running','review'].includes(task.status)],
    ['paused',$t("已暂停"),'paused',task => task.status === 'paused'],
    ['backlog',$t("草稿"),'backlog',task => task.status === 'backlog'],
    ['done',$t("已完成"),'done',task => ['done','completed','cancelled'].includes(task.status)],
  ];
  setHtml($('#tasks-table'), html`<div class="task-list">${groups.map(([id,label,status,match]) => {
    const tasks = page.items.filter(task => (archiveView || id === 'pinned' || !task.pinnedAt) && match(task));
    if (!tasks.length) return '';
    return html`<section class="task-list-group" aria-label="${label}" data-task-group="${id}"><h3 class="task-group-heading"><span class="task-state-icon" data-status-tone="${statusTone(
      status)}" aria-hidden="true">${statusShape(status)}</span>${label}<span class="task-group-count">${tasks.length}</span>${id === 'attention' ? html`<span class="task-group-hint">${$t(
        "回答澄清、验收交付或处理中断")}</span>` : ''}</h3>${tasks.map(task => {
      const run = runOfTask(task.id), editable = !archiveView && task.status === 'backlog' && !run;
      const title = html`<button class="task-title-link" ${editable ? html`data-edit-task="${task.id}"` : html`data-open-task="${task.id}"`} title="${task.title}">${task.title}</button>`;
      const workflow = workflowLabel(task);
      const project = !state.taskProject && task.projectId ? projectLabel(task.projectId) : null;
      const deleteAction = task.deletionBlockedBy === null ? html`<button class="small-button danger" data-delete-task="${task.id}">${$t("删除任务")}</button>` : '';
      const menu = archiveView ? html`${run ? html`<button class="small-button" data-open-task="${task.id}">${$t("查看任务")}</button>` : ''}${deleteAction}`
        : html`<button class="small-button" data-move-task="${task.id}">${$t("移动到项目")}</button><button class="small-button" data-task-pin="${task.id}" data-pinned="${String(Boolean(task.pinnedAt))}">${task.pinnedAt ? $t("取消置顶") : $t("置顶")}</button>${editable ?
          html`<button class="small-button" data-edit-task="${task.id}">${$t("编辑")}</button>` : ''}${task.status === 'done'
            ? html`<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : ''}${deleteAction}`;
      const next = archiveView ? html`<button class="small-button" data-unarchive-task="${task.id}">${$t("恢复任务")}</button>` : task.status === 'backlog' ? html`<button class="small-button" data-run-task="${task.id}">${$t("启动")}</button>` : task.status === 'done'
        ? html`<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : run ? html`<button class="small-button" data-open-task="${task.id}">${taskActionLabel(
          task.status)}</button>` : '';
      const displayStatus = archiveView ? 'archived' : task.status, timestamp = archiveView ? task.archivedAt : task.updatedAt;
      return html`<article class="task-row" data-task-id="${task.id}"><span class="task-state-icon" data-status-tone="${statusTone(displayStatus)}" title="${archiveView ? $t("已归档") : statusText[task.status] ||
        task.status}" aria-hidden="true">${statusShape(displayStatus)}</span><div class="task-row-title">${title}<span class="task-workflow" title="${[project,workflow].filter(Boolean).join(" · ")}">${[project,workflow].filter(Boolean).join(' · ')}</span></div><div class="task-row-step" data-status-tone="${statusTone(displayStatus)}">${taskRowStatus(task,
        run,archiveView)}</div><div class="task-row-members">${taskMemberAvatars(task.members, 5)}</div><time
        class="task-row-time" title="${exactTime(timestamp)}">${archiveView ? exactTime(timestamp) : timeAgo(timestamp)}</time><div class="task-row-actions" data-status-tone="${statusTone(displayStatus)}">${next}${
        task.deletionBlockedBy === 'active_inquiries' ? html`<span class="task-deletion-notice" title="${$t(
          "请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : ''}${actionMenu(menu,$t("任务更多操作"))}</div></article>`;
    })}</section>`;
  })}</div>${paginationMarkup(page,pageKey)}`);
  restoreTaskFocus(focusBefore);
}

export { taskMatchesChip, taskGroupOrder, renderTasks };
