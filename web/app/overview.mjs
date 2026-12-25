import { skeleton, htmlSlots, html, setHtml } from "../html.mjs";
// Overview counts, recent activity and current tasks.
import { $t } from "/client/i18n.mjs";
import { EVENT_KIND_LABEL as KIND_LABEL, STATUS_TEXT as statusText, classifyEvent, formatRelativeTime as timeAgo, partyName, providerLabel, taskActionLabel, taskMatchesFilter,
  taskNeedsAttention } from "/client/console-projections.mjs";
import { state } from "./state.mjs";
import { $, pill, roleColor, initialsOf, workspaceSummary } from "./components.mjs";
import { runtimeAuditText } from "./console-stream.mjs";

/* ---------- 总览 ---------- */
/** Paint activity, workspace counts and active Run summaries. */
function renderOverview() {
  if (!state.overviewCounts) {
    for (const id of ['stats-grid','active-run-panel','activity-panel','team-panel','task-panel']) {
      setHtml($('#'+id),state.overviewError ? html`<p role="alert">${state.overviewError}</p>` : skeleton($t("正在加载…"),id==='stats-grid'?1:3));
    }
    return;
  }
  const active = state.runs.filter((run) => taskMatchesFilter(run.status, "active"));
  const attention = state.runs.filter((run) => taskNeedsAttention(run.status));
  const counts=state.overviewCounts || {runs:{},tasks:{}};
  const attentionCount=Object.entries(counts.runs).filter(([status])=>taskNeedsAttention(status)).reduce((n,[,count])=>n+count,0);
  const awaitingAcceptance=counts.runs.awaiting_acceptance || 0;
  const attentionSummary = awaitingAcceptance
    ? htmlSlots($t("含 {0} 个待你验收"), html`<b>${awaitingAcceptance}</b>`)
    : attentionCount ? htmlSlots($t("有 {0} 个需要你处理"), html`<b>${attentionCount}</b>`) : $t("没有等待你的决策");
  const stats = [
    { label: $t("执行中 Run"), value: Object.entries(counts.runs).filter(([status])=>taskMatchesFilter(status,"active")).reduce((n,[,count])=>n+count,0), sub: attentionSummary },
    { label: $t("已完成任务"), value: counts.tasks.done || 0, sub: $t("共 {0} 个任务", [Object.values(counts.tasks).reduce((n,count)=>n+count,0)]) },
    { label: $t("可用数字员工"), value: state.agents.filter((agent) => agent.status === "active").length, sub: $t("可按需要编辑、停用或删除") },
  ];
  setHtml($("#stats-grid"), html`${stats.map((stat) => html`
    <div class="stat-card"><div class="stat-top"><span>${stat.label}</span></div>
    <div class="stat-value">${stat.value}</div><div class="stat-sub">${stat.sub}</div></div>`)}`);

  const current = attention[0] || active[0];
  const currentNeedsAttention = current && taskNeedsAttention(current.status);
  setHtml($("#active-run-panel"), html`
    <div class="panel-header"><div><div class="panel-kicker">${currentNeedsAttention ? "NEEDS YOUR ACTION" : "ACTIVE RUN"}</div><h3 class="panel-title">${currentNeedsAttention ? $t("需要你处理") : $t(
      "当前进行")}</h3></div>
    ${current ? html`<button class="panel-link" data-open-run="${current.id}">${currentNeedsAttention ? taskActionLabel(current.status) : $t("进入任务空间")} →</button>` : ""}</div>
    ${current ? html`<div class="run-card">
        <div class="run-card-top"><span class="run-name">${current.task?.title || $t("执行中")}</span>${pill(current.status)}</div>
        <p class="run-objective">${current.task?.objective || ""}</p>
        <div class="run-meta"><span>${$t("{0} · {1} 条 Trace", [statusText[current.status] || current.status, current.traceCount || 0])}</span><span>${current.id}</span></div>
      </div>` : html`<div class="empty-state"><strong>${$t("没有进行中或待处理任务")}</strong>${$t("创建一个任务，Baton 会自动组建流程并开始交付。")}<br /><button class="primary-button compact" data-goto="tasks">${$t(
        "去任务中心创建")}</button></div>`}`);

  const latest = state.events.slice(-6).reverse();
  setHtml($("#activity-panel"), html`
    <div class="panel-header"><div><div class="panel-kicker">SIGNAL</div><h3 class="panel-title">${$t("团队信号")}</h3></div></div>
    <div class="activity-list">${latest.length ? latest.map((event) => html`
      <div class="activity-row">
        <div class="activity-avatar ${roleColor(event.actor)}">${(partyName(event.actor?.type, event.actor?.name) || "B").slice(0, 1)}</div>
        <div class="activity-copy"><p><strong>${partyName(event.actor?.type, event.actor?.name) || "Baton"}</strong> · ${runtimeAuditText(event).slice(0,
          56)}${runtimeAuditText(event).length > 56 ? "…" : ""}</p>
        <time>${timeAgo(event.timestamp)} · ${KIND_LABEL[classifyEvent(event)] || event.type}</time></div>
      </div>`) : html`<div class="empty-state" style="margin:0"><strong>${$t("暂无记录")}</strong>${$t("执行事件会出现在这里。")}</div>`}</div>`);

  const team = state.teams[0];
  setHtml($("#team-panel"), html`
    <div class="panel-header"><div><div class="panel-kicker">TEAM</div><h3 class="panel-title">${team?.name || $t("团队")}</h3></div>
    <button class="panel-link" data-goto="teams">${$t("全部团队")} →</button></div>
    <div class="panel-body">
      ${team?.members?.length ? (team?.members || []).map((agent) => html`
        <div class="member-row">
          <div class="member-avatar ${roleColor(agent)}">${initialsOf(agent)}</div>
          <div><span class="member-name">${agent.name}</span><span class="member-role">${agent.type === "human" || agent.id === "human_operator" ? $t("本机人类") : providerLabel(agent)}</span></div>
          <span class="member-status">${agent.type === "human" || agent.id === "human_operator" ? $t("人类成员") : `● ${agent.status === "active" ? $t("可用") : $t("停用@@status")}`}</span>
        </div>`) : html`<div class="directory-empty" role="status"><strong>${$t("还没有团队")}</strong>${$t("先创建业务数字员工，再组合成团队。")}</div>`}
      ${team ? html`<div class="sysrole-note">${$t("团队用于批量选人；任务与群聊独立保存员工。")}</div>` : ""}
    </div>`);

  const recentTasks = [...state.tasks].sort((left, right) => Number(taskNeedsAttention(right.status)) - Number(taskNeedsAttention(left.status))).slice(0, 3);
  setHtml($("#task-panel"), html`
    <div class="panel-header"><div><div class="panel-kicker">TASKS</div><h3 class="panel-title">${$t("最近任务")}</h3></div>
    <button class="panel-link" data-goto="tasks">${$t("任务中心")} →</button></div>
    <div class="panel-body">
      ${recentTasks.length ? recentTasks.map((task) => html`
        <button class="task-row" data-open-task="${task.id}" title="${$t("打开该任务的任务空间")}">
          <span class="task-priority ${taskNeedsAttention(task.status) ? "high" : ""}"></span>
          <span class="task-row-copy"><span class="task-row-title">${task.title}</span><span class="task-row-meta">${workspaceSummary(task)} · ${timeAgo(task.updatedAt)}</span></span>
          ${pill(task.status)}
        </button>`) : html`<div class="empty-state" style="margin:0"><strong>${$t("还没有任务")}</strong>${$t("从「新建任务」开始。")}</div>`}
    </div>`);
}

export { renderOverview };
