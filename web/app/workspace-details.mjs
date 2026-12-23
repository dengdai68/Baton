import { html, setHtml } from "../html.mjs";
// Employee profiles, frozen task details and workspace DOM reconciliation.
import { taskUsageMarkup } from "../usage.mjs";
import { usageSummary } from "/client/usage.mjs";
import { $t, $tm } from "/client/i18n.mjs";
import { runtimeLabel } from "/client/runtime-providers.mjs";
import { employeeDetailMarkup, stopExecutionButton } from "../communication.js";
import { extensionAvatarColor } from "../marketplace.mjs";
import { workflowFocusRows, formatExactTime as exactTime, roleExecutionStatus, workflowDisplay } from "/client/console-projections.mjs";
import { state } from "./state.mjs";
import { loadVendor, $, pill, roleColor, initialsOf } from "./components.mjs";
import { attachEmployeeMemories } from "./employee-memory.mjs";
import { api } from "./api.mjs";
import { openModal, closeModal } from "./dialogs.mjs";
import { markdownContent } from "./console-content.mjs";

/** Wire employee profiles, frozen task details and workspace DOM reconciliation. */
export function createWorkspaceDetails({ communicationUI }) {
  /* ---------- 任务空间 ---------- */
  /** Find the latest traced employee still present in the workspace. */
  function latestExecutedAgentId(agents, traces) {
    const ids=new Set(agents.map(agent=>agent.id));
    const latest=traces.reduce((found,trace)=>{
      if(!ids.has(trace.agentId))return found;
      const timestamp=Date.parse(trace.startedAt || trace.createdAt)||0;
      return !found || timestamp>=(Date.parse(found.startedAt || found.createdAt)||0)?trace:found;
    },null);
    return latest?.agentId || null;
  }

  /** Show the task directory with its copy and open actions. */
  function workspaceDirectoryDetails(task) {
    const absolute = task.workspacePath || "";
    const taskRoot = (task.taskWorkspacePath || "").replace(/\/+$/, "");
    const relative = taskRoot && absolute.startsWith(`${taskRoot}/`)
      ? `…/${absolute.slice(taskRoot.length + 1)}`
      : absolute.replace(/\/+$/, "").split("/").at(-1) || ".";
    return html`<h5>${$t("工作目录")}</h5><div class="workspace-path"><span title="${absolute}">${relative}</span><button class="text-action" data-copy="${absolute}">${$t(
      "复制")}</button><button class="text-action" data-open-workspace-directory>${$t("打开")}</button></div>`;
  }

  /** Show an employee profile and progressively fill runtime and usage details. */
  async function showEmployeeDetail(member, {drawer = false} = {}) {
    await Promise.all([loadVendor("marked"),loadVendor("dompurify")]).catch(() => {});
    const profileMarkup=employee=>employeeDetailMarkup(employee,{showRuntime:!drawer,renderContent:markdownContent,renderAvatar:agent=>html`<span class="agent-card-avatar ${roleColor(agent)}">${initialsOf(
      agent)}</span>`});
    openModal(drawer ? html`<header class="directory-detail-header"><h2>${$t("员工详情")}</h2><button type="button" class="small-button" data-profile-chat>${$t("对话")}</button><button type="button"
      class="small-button" data-edit-agent="${member.id}">${$t("编辑")}</button><button type="button" class="ghost-button" data-close-modal aria-label="${$t("关闭员工详情")}">×</button></header><div
      class="directory-detail-body"><div data-employee-profile>${profileMarkup(member)}</div><section class="employee-profile-section" data-employee-runtime><h4>${$t(
      "运行配置")}</h4><p class="field-hint" role="status">${$t("正在读取…")}</p></section><section class="employee-profile-section" data-employee-tools><h4>${$t("工具")}</h4><p class="field-hint"
      role="status">${$t("正在读取…")}</p></section></div>` : html`${profileMarkup(member)}<div class="form-actions"><button class="ghost-button" data-close-modal>${$t(
        "关闭")}</button></div>`, {drawer});
    $('#modal-content').closest('.modal').classList.add('employee-detail-modal');
    if(!drawer)return;
    const usageSection = document.createElement('section');
    usageSection.className = 'employee-profile-section';
    setHtml(usageSection, html`<h4>${$t("近 30 天用量")}</h4><p role="status">${$t("正在读取…")}</p>`);
    const profileBody = $('#modal-content .directory-detail-body') || $('#modal-content');
    profileBody.append(usageSection);
    attachEmployeeMemories(profileBody,member);
    const usageStatus = usageSection.querySelector('p');
    api('/api/agents/'+encodeURIComponent(member.sourceAgentId || member.id)+'/usage?period=30d')
      .then(report => { usageStatus.textContent = usageSummary(report.totals); })
      .catch(error => { usageStatus.textContent = $tm(error.message); });
    $('#modal-content').closest('.modal').classList.add('detail-drawer');
    const host=$('[data-employee-profile]'),runtimeHost=$('[data-employee-runtime]'),toolsHost=$('[data-employee-tools]');
    $('[data-profile-chat]').onclick=()=>{closeModal();communicationUI.open('agent',member.id);};
    const tools=['pluginIds','mcpIds'].flatMap((key,index)=>[...new Set([...(member.runtime?.extensionSelection?.[key] || []),...(member.inheritedExtensionSelection?.[key] || [])])].map(id=>({
      id,kind:index?'MCP':$t("插件"),path:index?'mcp-marketplace':'marketplace'})));
    const [profiles,roles,extensions]=await Promise.all([
      api('/api/settings/runtime-profiles').then(result=>result.profiles).catch(()=>null),
      Promise.allSettled((member.roleIds || []).map(id=>api(`/api/roles/${encodeURIComponent(id)}`).then(result=>result.role))),
      Promise.allSettled(tools.map(tool=>api(`/api/runtime/${tool.path}/${encodeURIComponent(tool.id)}`)))
    ]);
    if(!host.isConnected)return;
    setHtml(host, html`${profileMarkup({...member,roles:roles.map((result,index)=>result.status==='fulfilled'?result.value:{name:state.roles.find(role=>role.id===member.roleIds[index])?.name || $t(
      "角色"),
      prompt:$t("角色提示词读取失败")})})}`);
    const profile=profiles?.find(profile=>profile.id===member.runtime?.profileId);
    setHtml(runtimeHost, html`<h4>${$t("运行配置")}</h4>${profile?html`<dl class="employee-runtime-details"><dt>${$t("运行时")}</dt><dd>${runtimeLabel(profile.provider)}</dd><dt>${$t("模型")}</dt><dd>${
      (member.runtime?.model ?? profile.model) || $t("CLI 默认模型")}</dd><dt>${$t("思考等级")}</dt><dd>${(member.runtime?.effort ?? profile.effort) || $t("默认")}</dd></dl>`:html`<p class="field-hint" role="${profiles?'status':'alert'}">${profiles
        ?$t("当前 Runtime 配置不可用"):$t("运行配置读取失败，请重新打开详情。")}</p>`}`);
    setHtml(toolsHost, html`<h4>${$t("工具")}</h4>${tools.length?html`<div class="directory-person-chips">${tools.map((tool,
      index)=>html`<span><span class="agent-card-avatar color-${extensionAvatarColor(tool.id)}">${(extensions[
        index].status==='fulfilled'?extensions[index].value.name:tool.kind).slice(0,1)}</span>${extensions[index].status==='fulfilled'?extensions[index].value.name:tool.id}<small>${tool.kind}${
          extensions[index].status==='rejected'?` · ${$t("读取失败")}`:''}</small></span>`)}</div>`:html`<p class="field-hint">${$t("未选择插件或 MCP。")}</p>`}`);
  }

  /** Render the recorded task description with the reader's disclosure state. */
  function taskDescriptionMarkup(task, view) {
    const characters = Array.from(task.objective || "");
    const long = characters.length > 100;
    const expanded = Boolean(view.descriptionExpanded);
    const text = long && !expanded ? `${characters.slice(0, 100).join("")}…` : characters.join("");
    return html`<h5>${$t("任务描述")}</h5><div id="task-description-content" class="workspace-brief"><p>${text}</p></div>${long ? html`<button class="text-action" data-toggle-task-description
      aria-expanded="${String(expanded)}" aria-controls="task-description-content">${expanded ? $t("收起") : $t("展开")}</button>` : ""}`;
  }

  /** Render frozen task facts, workflow focus, members and usage. */
  function workspaceDetailsMarkup(workspace, { agents, currentFocusNode, view }) {
    const { run, traces = [] } = workspace;
    const focusRows = workflowFocusRows(workspace).map(({ node, status, label, current, agentId, agentName }) => {
      const executor = agentId && (agents.find(agent => agent.id === agentId)?.name || agentName || agentId);
      const caption = executor ? `${executor} · ${label}` : status === "pending" ? "—" : label;
      const circle = html`<circle cx="8" cy="8" r="6"/>`;
      const icon = status === "done" ? html`<path d="m5 8 2 2 4-4"/>` : status === "failed" ? html`<path d="M8 4.5v4M8 11h.01"/>`
        : ["running", "current", "waiting"].includes(status) ? html`<circle cx="8" cy="8" r="2" fill="currentColor"/>` : '';
      return html`<li class="workflow-focus-row" data-focus-state="${status}"${current ? html` aria-current="step"` : ""}>
      <svg class="workflow-focus-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">${circle}${icon}</svg>
      <span class="workflow-focus-title">${node.title}</span><small${executor ? html` title="${caption}"` : ""}>${caption}</small></li>`;
    });
    const memberRows = agents.map(agent => {
      const execution = roleExecutionStatus(run, traces, agent.id, workspace.dispatches);
      const question = (workspace.pendingQuestions || []).some(item => item.sender?.id === agent.id && item.recipient?.type === "human");
      const badge = execution.state === "retrying" ? html`<small class="task-member-retrying">${execution.label}</small>`
        : execution.failed ? html`<small class="task-member-error">${$t("执行失败")}</small>`
        : question ? html`<small class="task-member-waiting">${$t("待回答")}</small>` : "";
      return html`<div class="task-member-row"><button class="text-action task-member-identity" data-task-member-detail="${agent.id}" title="${agent.name}">
      <span class="role-avatar ${roleColor(agent)}">${initialsOf(agent)}
        ${agent.id === run.manager.id ? html`<span class="task-manager-star avatar-manager-mark" aria-label="${$t("本次经理")}">★</span>` : ""}
        ${execution.active ? html`<span class="member-running-dot" role="status" aria-label="${$t("正在运行")}" title="${$t("正在运行")}"></span>` : ""}
      </span><span>${agent.name}</span></button>${badge}
      ${stopExecutionButton(execution.activeTrace?.id, agent.name)}
      <button class="text-action member-console-icon" data-task-member-console="${agent.id}"
        aria-label="${$t("查看 {0} 的控制台", [agent.name])}" aria-haspopup="dialog">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg></button></div>`;
    });
    return html`<aside id="workspace-details" class="workspace-details" aria-label="${$t("任务详情")}" ${view.detailsOpen ? "" : "hidden"}>
      <h4>${$t("概要")}</h4>
      <dl class="workspace-properties">
        <div><dt>${$t("状态")}</dt><dd>${pill(run.status, run.status === "paused" && run.idlePatrolStopped ? $t("已挂起 · 等待新指令") : undefined)}</dd></div>
        <div><dt>${$t("经理")}</dt><dd>${run.manager?.name || "—"}</dd></div>
        <div><dt>${$t("开始")}</dt><dd><time title="${run.startedAt || run.createdAt ? exactTime(run.startedAt || run.createdAt) : "—"}">${run.startedAt || run.createdAt ? exactTime(run.startedAt
        || run.createdAt) : "—"}</time></dd></div>
        <div><dt>${$t("工作流@@field")}</dt><dd><button class="text-action task-workflow-link" data-task-workflow-details>${workflowDisplay(run.task.workflowSnapshot).name || $t(
          "当前工作流")} ↗</button></dd></div>
        ${run.task.sourceChat ? html`<div><dt>${$t("任务来源")}</dt><dd><button class="text-action" data-source-chat="${run.task.sourceChat.conversationId}">${$t("返回群聊")}</button></dd></div>` : ''}
        ${taskUsageMarkup(workspace.taskUsage)}
        <div><dt>${$t("当前执行")}</dt><dd>${(workspace.traces || []).filter(trace=>trace.status==="running").map(trace=>agents.find(agent=>agent.id===trace.agentId)?.name || trace.agentId).join("、") ||
          $t("暂无执行成员")}</dd></div>
        <div><dt>${$t("数字员工")}</dt><dd>${$t("{0} 位", [agents.length])}</dd></div>
        <div><dt>${$t("文件")}</dt><dd><button class="text-action" data-ws-tab="directory">${$t("打开工作目录 ↗")}</button></dd></div>
        ${run.task.kind === 'automation' ? html`<div><dt>${$t("任务来源")}</dt><dd>${$t("自动化 · 配置 v{0}",
          [run.task.automationVersion])}</dd></div>${run.confirmedBy ? html`<div><dt>${$t("完成方式")}</dt><dd>${run.confirmedBy === 'automation' ? $t("自动确认") : $t("手动确认")} · ${exactTime(
            run.confirmedAt)}</dd></div>` : run.status === 'awaiting_acceptance' ? html`<div><dt>${$t("验收安排")}</dt><dd>${$t("下一轮开始前自动确认，也可提前确认完成。")}</dd></div>` : ''}` : ''}
      </dl>
      <details class="workspace-workflow-focus" data-workspace-disclosure="workflow-focus" ${view.disclosures?.["workflow-focus"] === false ? "" : "open"}><summary>${$t(
        "协作焦点")}</summary><ol class="workflow-focus-list">${focusRows.length ? focusRows : html`<li class="workflow-focus-empty">${$t("暂无工作流节点")}</li>`}</ol><p class="workflow-focus-note">${$t(
        "依据交接记录与经理当前焦点呈现，不代表平台判定完成度。")}</p></details>
      <section class="task-member-section"><header><h5>${$t("成员")}<span>${agents.length}</span></h5>
        ${!run.task.archivedAt && !["completed","cancelled"].includes(run.status) ? html`<button class="text-action member-console-icon" data-edit-task-members
          aria-label="${$t("编辑任务成员")}" title="${$t("添加或移除成员")}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M12 5v14M5 12h14"/></svg></button>` : ''}</header><div class="task-member-list">${memberRows}</div></section>
      <section class="workspace-context">${taskDescriptionMarkup(run.task, view)}</section>
      <section class="workspace-directory-details" id="workspace-directory-details">${workspaceDirectoryDetails(run.task)}</section>
    </aside>`;
  }

  // Park the inactive file tree outside the document. Both trees own an
  // identical source switch, and only the visible one should receive actions.
  const filePanels = new WeakMap();
  function showPanel(panel, hidden) {
    if (hidden === panel.hidden) return;
    if (panel.id === "working-directory-panel" || panel.id === "working-diff-panel") {
      if (hidden) {
        const parked = document.createDocumentFragment();
        parked.append(...panel.childNodes);
        filePanels.set(panel, parked);
      } else if (filePanels.has(panel)) {
        panel.append(filePanels.get(panel));
        filePanels.delete(panel);
      }
    }
    panel.hidden = hidden;
  }

  // Only the active Run owns live panels. Their renderers update the contents,
  // while the shell owns visibility, navigation and the inspector.
  function updateWorkspaceMarkup(box, markup, sameRun, sameAgent) {
    if (!sameRun) { setHtml(box, markup); return; }
    const template = document.createElement("template"); setHtml(template, markup);
    const reconcile = (parent, incoming) => {
      let cursor = parent.firstChild;
      for (const fresh of [...incoming.childNodes]) {
        let kept = null;
        if (fresh.nodeType === 1 && fresh.matches(".workspace-body, .workspace-main")) {
          kept = [...parent.children].find(child => child.classList.contains(fresh.classList[0]));
          if (kept) {
            kept.className = fresh.className;
            reconcile(kept, fresh);
          }
        } else if (fresh.nodeType === 1 && fresh.getAttribute("role") === "tabpanel" && fresh.id) {
          kept = [...parent.children].find(child => child.id === fresh.id);
          if (kept) {
            showPanel(kept, fresh.hidden);
            kept.setAttribute("aria-labelledby", fresh.getAttribute("aria-labelledby"));
          }
        } else if (fresh.nodeType === 1 && fresh.id === "console-panel") {
          // Keep the native modal in the top layer, including across member switches.
          kept = parent.querySelector("#console-panel");
          if (kept) {
            // Preserve the log DOM and reading position when only the header changes.
            const selector = sameAgent ? ".console-heading" : ".console-main";
            const old = kept.querySelector(selector), next = fresh.querySelector(selector);
            if (old && next && (!sameAgent || old.outerHTML !== next.outerHTML)) old.replaceWith(next);
          }
        }
        const node = kept || (cursor?.nodeType === fresh.nodeType && cursor.isEqualNode(fresh) ? cursor : fresh);
        if (node !== cursor) parent.insertBefore(node, cursor);
        cursor = node.nextSibling;
      }
      while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
    };
    reconcile(box, template.content);
  }

  return { latestExecutedAgentId, showEmployeeDetail, workspaceDetailsMarkup, updateWorkspaceMarkup };
}
