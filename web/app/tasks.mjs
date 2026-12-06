// Task filters, status groups and results for current and archived tasks.
import { $t, $tm } from "/client/i18n.mjs";
import { paginate, paginationMarkup } from "../pagination.mjs";
import { closeFloatingLists } from "../floating-list.mjs";
import { autoRetryLabel, STATUS_TEXT as statusText, formatExactTime as exactTime, formatRelativeTime as timeAgo, taskActionLabel, taskNeedsAttention,
  workflowDisplay } from "/client/console-projections.mjs";
import { state, runOfTask } from "./state.mjs";
import { $, $$, esc, statusTone, statusShape, pill, roleColor, initialsOf, setTitleCount, actionMenu } from "./components.mjs";
import { inboxStatusIcon } from "./inbox.mjs";

/* ---------- 任务中心 ---------- */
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
  const label = autoRetryLabel(task.autoRetry) || labels[task.status] || statusText[task.status] || task.status;
  // Directory Run summaries may contain only IDs/status. Never invent details.
  const detail = task.status === 'awaiting_acceptance' && Number.isInteger(run?.artifactFileCount) ? $t("{0} 个文件", [run.artifactFileCount])
    : ['failed', 'blocked'].includes(task.status) ? $tm(run?.failure?.message) : '';
  return `<span>${esc(label)}</span>${detail ? `<span class="task-step-detail"> · ${esc(detail)}</span>` : ''}`;
}

/** Render active task groups or the archived task table. */
function renderTasks() {
  closeFloatingLists($("#tasks-table"));
  const archiveView = state.taskArchiveView;
  const pageKey = archiveView ? "archive" : "tasks", loading = state.directoryStatus?.[pageKey];
  const directoryReady = Boolean(state.directoryPages?.[pageKey]);
  const candidates = state.taskCandidates || state.tasks.filter(task => !task.archivedAt);
  $("#tasks-heading").innerHTML = archiveView
    ? `<div><h2>${$t("归档历史")}</h2><p>${$t("归档的任务保留完整记录，可以恢复到任务中心或删除。")}</p></div>`
    : `<div><h2>${$t("任务")}<span class="tb-count">${candidates.length}</span></h2><p>${$t("创建任务、跟进协作与交接，并在这里确认交付。需要你处理的事项始终排在最前。")}</p></div>`;
  // Keep the form mounted so live refreshes preserve input, selection and focus.
  const mountSearch = !$("#task-search-form");
  if (mountSearch) {
    const search = state.taskSearch || {};
    $("#task-filter-bar").innerHTML = `<form id="task-search-form" class="task-search-form" role="search" aria-label="${$t("搜索任务")}">
      <div class="task-chips" role="group" aria-label="${$t("任务快捷视图")}"></div>
      <label class="task-search-name"><span class="sr-only">${$t("任务名称")}</span>` +
      `<input type="search" name="name" placeholder="${$t("筛选任务名称")}" value="${esc(search.name || "")}" /><kbd aria-hidden="true">/</kbd></label>
      <div class="task-filter-control">` +
      `<button type="button" class="ghost-button" data-task-filters aria-expanded="false" aria-controls="task-filter-panel">` +
      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">` +
      `<path d="M4 6h16M7 12h10M10 18h4"/></svg>${$t("筛选")}</button>
        <div id="task-filter-panel" class="task-filter-panel" hidden>
          <label>${$t("任务状态")}<select name="status"><option value="all">${$t("全部状态")}` +
      `</option>${["backlog", "planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused", "blocked", "failed", "done", "cancelled"].map(id =>
        `<option value="${id}" ${search.status === id ? 'selected' : ''}>${statusText[id]}</option>`).join('')}` +
      `</select></label>
          <label>${$t("工作流@@field")}<select name="workflow"><option value="all">${$t("全部工作流")}</option></select></label>
        </div>
      </div>
    </form>`;
  }
  const chips = [['all',$t("全部")], ['attention',$t("待我处理")], ['active',$t("进行中")], ['backlog',$t("草稿")], ['done',$t("已完成")]];
  const chipMarkup = chips.map(([id,label]) => `<button type="button" class="task-chip" data-task-chip="${id}" aria-pressed="${!archiveView && (state.taskChip || 'all') === id}">${label} ` +
    `<span class="task-chip-count">${!directoryReady && loading ? '—' : candidates.filter(task => taskMatchesChip(task.status,id)).length}</span>` +
    `</button>`).join('')
    + `<button type="button" class="task-chip" data-task-center-page="${archiveView ? 'current' : 'archive'}" aria-pressed="${Boolean(archiveView)}">${archiveView
      ? $t("返回任务") : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">` +
      `<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/></svg> ${$t("归档")}`}</button>`;
  const chipHost = $('#task-search-form .task-chips');
  if (chipHost.innerHTML !== chipMarkup) {
    const focusedChip = $('#task-search-form .task-chip:focus')?.dataset.taskChip;
    chipHost.innerHTML = chipMarkup;
    if (focusedChip) $(`[data-task-chip="${focusedChip}"]`)?.focus();
  }
  const workflowSelect = $("#task-search-form select[name=workflow]");
  const workflowNames = new Map([...(state.catalogReferences?.workflowTemplates||state.workflowTemplates),...(state.catalogReferences?.taskWorkflows||[])].map(item => [item.id, item.name]));
  for (const task of state.tasks) if (task.workflowTemplateId && !workflowNames.has(task.workflowTemplateId)) {
    workflowNames.set(task.workflowTemplateId, task.workflowSnapshot?.name || task.workflowTemplateId);
  }
  const workflowOptions = `<option value="all">${$t("全部工作流")}</option>${[...workflowNames].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join("")}`;
  if (workflowSelect.innerHTML !== workflowOptions) {
    const selection = mountSearch ? state.taskSearch.workflow : workflowSelect.value;
    workflowSelect.innerHTML = workflowOptions;
    workflowSelect.value = workflowNames.has(selection) ? selection : "all";
  }
  const actionMarkup = `<div class="task-layout-switch" role="group" aria-label="${$t("任务布局")}">` +
    `<button type="button" class="small-button" data-task-layout="list" aria-label="${$t("列表")}" title="${$t("列表")}" aria-pressed="true">` +
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"` +
    ` aria-hidden="true">` +
    `<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg></button>` +
    `<button type="button" class="small-button" data-task-layout="board" aria-label="${$t("看板")}" title="${$t("看板")}" aria-pressed="false">` +
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">` +
    `<rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="12" rx="1"/></svg></button></div>` +
    `<button type="button" class="primary-button" data-action="new-task">` +
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">` +
    `<path d="M12 5v14M5 12h14"/></svg>${$t("新建任务")}</button>`;
  const actionHost = $('#task-header-actions');
  if (!actionHost.innerHTML) actionHost.innerHTML = actionMarkup;
  const page = state.directoryPages?.[pageKey] || paginate([],1);
  if(!directoryReady && loading) {
    setTitleCount('tasks',NaN);
    $('#tasks-table').innerHTML=loading.error ? `<div class="directory-empty" role="alert"><strong>${$t("任务读取失败")}</strong>${esc(loading.error)}` +
      `<button class="small-button" data-retry-directory>${$t("重试")}</button></div>` : `<div class="directory-empty is-loading" role="status" aria-busy="true"><strong>${$t("正在读取任务")}</strong>${$t(
        "任务状态与列表正在加载。")}</div>`;
    return;
  }
  state.listPages[pageKey] = page.page;
  setTitleCount('tasks', archiveView ? page.total : candidates.length);
 const layout = state.taskLayout || 'list';
 $$('.task-layout-switch button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.taskLayout===layout)));
 if (!page.items.length) {
   $('#tasks-table').innerHTML = `<div class="directory-empty" role="status"><strong>${$t("没有匹配的任务")}</strong>${archiveView ? $t("请调整筛选条件，或清空任务名称查看归档任务。") : $t("请调整筛选条件，或清空任务名称查看全部任务。")}</div>`;
   return;
 }
 if(!archiveView && layout==='board') {
   const groups=[[$t("草稿"),'backlog',task=>task.status==='backlog'],[$t("进行中"),'running',task=>['planning','running','review','paused'].includes(task.status)],[$t("待我处理"),'awaiting_human',
     task=>task.status!=='paused'&&taskNeedsAttention(task.status)],[$t("已完成"),'done',task=>['done','completed','cancelled'].includes(task.status)]];
   $('#tasks-table').innerHTML=`<div class="task-board">${groups.map(([label,status,match])=>`<section><h3>${inboxStatusIcon(status)}${label} <small>${page.items.filter(match).length}</small></h3>${
     page.items.filter(match).map(task=>{
     const members = (task.memberAgentIds || []).slice(0,4).map(id => task.memberSnapshots?.find(agent => agent.id === id) || (state.catalogReferences?.agents || state.agents || []).find(agent =>
       agent.id === id)).filter(Boolean);
     const boardStatus = autoRetryLabel(task.autoRetry) || statusText[task.status] || task.status;
     const action = task.status === 'backlog' ? 'data-edit-task' : 'data-open-task';
     const avatars = members.map(agent => `<span class="stack-avatar ${esc(roleColor(agent))}" title="${esc(agent.name)}">${esc(initialsOf(agent))}</span>`).join('');
     const status = ['backlog','done','completed'].includes(task.status) ? `<span class="task-row-members">${avatars}</span>`
       : `<span class="board-task-status" data-status-tone="${statusTone(task.status)}">${inboxStatusIcon(task.status)}${esc(boardStatus)}</span>`;
     return `<article class="board-task" data-board-task="${esc(task.id)}"><span class="task-workflow">${esc(workflowDisplay(task.workflowSnapshot)?.name || $t("默认协作"))}</span>
       <h4><button class="text-action" ${action}="${esc(task.id)}">${esc(task.title)}</button></h4>
       <div class="board-task-footer">${status}<time title="${esc(exactTime(task.updatedAt))}">${timeAgo(task.updatedAt)}</time></div></article>`;
   }).join('') || `<p class="field-hint">${$t("本页暂无任务")}</p>`}</section>`).join('')}</div>${paginationMarkup(page,pageKey)}`;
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
   $('#tasks-table').innerHTML = `<div class="task-list">${groups.map(([id,label,status,match]) => {
     const tasks = page.items.filter(task => (id === 'pinned' || !task.pinnedAt) && match(task));
     if (!tasks.length) return '';
     return `<section class="task-list-group" aria-label="${label}" data-task-group="${id}"><h3 class="task-group-heading">` +
       `<span class="task-state-icon" data-status-tone="${statusTone(status)}" aria-hidden="true">${statusShape(status)}</span>${label}` +
       `<span class="task-group-count">${tasks.length}` +
       `</span>${id === 'attention' ? `<span class="task-group-hint">${$t("回答澄清、验收交付或处理中断")}</span>` : ''}</h3>${tasks.map(task => {
       const run = runOfTask(task.id), editable = task.status === 'backlog' && !run;
       const title = `<button class="task-title-link" ${editable ? `data-edit-task="${esc(task.id)}"` : `data-open-task="${esc(task.id)}"`} title="${esc(task.title)}">${esc(task.title)}</button>`;
       const menu = `<button class="small-button" data-task-pin="${esc(task.id)}" data-pinned="${Boolean(task.pinnedAt)}">${task.pinnedAt ? $t("取消置顶") : $t("置顶")}` +
         `</button>${editable ? `<button class="small-button" data-edit-task="${esc(task.id)}">${$t("编辑")}</button>` : ''}${task.status === 'done'
           ? `<button class="small-button" data-archive-task="${esc(task.id)}">${$t("归档")}</button>` : ''}${task.deletionBlockedBy === null ? `<button class="small-button danger" data-delete-task="${
           esc(task.id)}">${$t("删除任务")}</button>` : ''}`;
       const next = task.status === 'backlog' ? `<button class="small-button" data-run-task="${esc(task.id)}">${$t("启动")}</button>` : task.status === 'done'
         ? `<button class="small-button" data-archive-task="${esc(task.id)}">${$t("归档")}</button>` : run ? `<button class="small-button" data-open-task="${esc(task.id)}">${taskActionLabel(
         task.status)}</button>` : '';
       const members = (task.memberAgentIds || []).slice(0,5).map(id => task.memberSnapshots?.find(agent => agent.id === id) || (state.catalogReferences?.agents || state.agents || []).find(agent =>
         agent.id === id)).filter(Boolean);
       return `<article class="task-row" data-task-id="${esc(task.id)}">` +
         `<span class="task-state-icon" data-status-tone="${statusTone(task.status)}" title="${esc(statusText[task.status] || task.status)}" aria-hidden="true">${statusShape(task.status)}` +
         `</span><div class="task-row-title">${title}` +
         `<span class="task-workflow">${esc(workflowDisplay(task.workflowSnapshot)?.name || task.workflowTemplateId || '—')}</span></div>` +
         `<div class="task-row-step" data-status-tone="${statusTone(task.status)}">${taskRowStatus(task,run)}</div>` +
         `<div class="task-row-members">${members.map(agent => `<span class="stack-avatar ${esc(roleColor(agent))}" title="${esc(agent.name)}">${esc(initialsOf(agent))}</span>`).join('')}` +
         `</div><time class="task-row-time" title="${esc(exactTime(task.updatedAt))}">${timeAgo(task.updatedAt)}</time>` +
         `<div class="task-row-actions" data-status-tone="${statusTone(task.status)}">${next}${task.deletionBlockedBy === 'active_inquiries' ? `<span class="task-deletion-notice" title="${$t(
           "请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : ''}${actionMenu(menu,$t("任务更多操作"))}` +
         `</div></article>`;
     }).join('')}</section>`;
   }).join('')}</div>${paginationMarkup(page,pageKey)}`;
   return;
 }
 $("#tasks-table").innerHTML = `<table class="table task-inventory"><colgroup><col class="col-task" /><col class="col-workflow" /><col class="col-status" />` +
   `<col class="col-updated" /><col class="col-actions" /></colgroup><thead><tr>
      <th>${$t("任务名称")}</th><th>${$t("工作流@@field")}</th><th>${$t("状态")}</th><th>${archiveView ? $t("归档时间") : $t("更新@@time")}</th><th style="text-align:right">${$t("操作")}</th>
    </tr></thead><tbody>
    ${page.items.map((task) => {
      const run = runOfTask(task.id);
      const editable = task.status === 'backlog' && !run;
      const canDelete = task.deletionBlockedBy === null;
      const openAction = task.status === "backlog"
        ? `<button class="small-button" data-run-task="${task.id}">${$t("启动")}</button>` : "";
      const editAction = editable ? `<button class="small-button" data-edit-task="${task.id}">${$t("编辑")}</button>` : '';
      const deleteAction = canDelete ? `<button class="small-button danger" data-delete-task="${task.id}">${$t("删除任务")}</button>` : "";
      const deletionNotice = task.deletionBlockedBy === "active_inquiries" ? `<span class="task-deletion-notice" title="${$t("请等待当前答疑完成后重试删除。")}">${$t("答疑进行中")}</span>` : "";
      const secondary = archiveView
        ? `<button class="small-button" data-unarchive-task="${task.id}">${$t("恢复任务")}</button>${deleteAction}`
        : `${task.status === "done" ? `<button class="small-button" data-archive-task="${task.id}">${$t("归档")}</button>` : ""}${deleteAction}`;
      const nextAction = openAction || (run ? `<button class="small-button" data-open-task="${task.id}">${taskActionLabel(task.status)}</button>` : '');
      const action = `${nextAction}${deletionNotice}${actionMenu(`${editAction}${secondary}`, $t("任务更多操作"))}`;
      return `<tr>
        <td>${run ? `<button class="table-title task-title-link" data-open-task="${task.id}" title="${esc(task.title)}">${esc(task.title)}</button>` : editable
          ? `<button class="table-title task-title-link" data-edit-task="${task.id}" title="${esc(task.title)}">${esc(task.title)}</button>` : `<span class="table-title">${esc(
          task.title)}</span>`}</td>
        <td class="task-workflow">${esc(workflowDisplay(task.workflowSnapshot)?.name || task.workflowTemplateId || "—")}</td>
        <td>${pill(task.status)}</td>
        <td class="task-updated" title="${esc(archiveView ? exactTime(task.archivedAt) : exactTime(task.updatedAt))}">${archiveView ? exactTime(task.archivedAt) : timeAgo(task.updatedAt)}</td>
        <td><div class="table-actions">${action}</div></td>
      </tr>`;
    }).join("")}</tbody></table>${paginationMarkup(page, pageKey)}`;
}

export { taskMatchesChip, taskGroupOrder, renderTasks };
