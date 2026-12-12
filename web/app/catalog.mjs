import { htmlSlots, html, insertHtml, setHtml } from "../html.mjs";
// Employee, team, role and workflow directories and editors.
import { $t, intlLocale } from "/client/i18n.mjs";
import { runtimeLabel } from "/client/runtime-providers.mjs";
import { workflowConnections } from "/client/workflow-description.mjs";
import { createWorkflowEditor } from "../workflow-editor.mjs";
import { disposeWorkflowGraphs } from "../manual-graphs.mjs";
import { createEmployeeMultiSelect, extensionAvatarColor } from "../marketplace.mjs";
import { runtimeEffortOptions } from "../settings.mjs";
import { paginate } from "../pagination.mjs";
import { closeFloatingLists } from "../floating-list.mjs";
import { formatExactTime as exactTime, formatRelativeTime as timeAgo, providerLabel, workspaceAgents } from "/client/console-projections.mjs";
import { state, session } from "./state.mjs";
import { loadVendor, $, toast, roleColor, initialsOf, setTitleCount, actionMenu, renderListPager } from "./components.mjs";
import { api } from "./api.mjs";
import { openModal, closeModal, clearInvalidField, setInvalid, clearInvalid } from "./dialogs.mjs";
import { workflowDiagramCanvas, mountWorkflowDiagram } from "./manual.mjs";

/** Wire employee, team, role and workflow directories and editors. */
export function createCatalog({ loadCatalogReferences, refresh, marketplaceUI, loadWorkspace }) {
  /* ---------- 团队 ---------- */
  /** Show the team directory and its member references. */
  function renderTeams() {
    closeFloatingLists($("#teams-grid"));
    const query = ($("#teams-search")?.value || "").trim().toLocaleLowerCase();
    const rows = state.teams.filter(team => `${team.name} ${team.mission || ""}`.toLocaleLowerCase().includes(query));
    const page = state.directoryPages?.teams || paginate([],1); state.listPages.teams = page.page;
    setTitleCount('teams', page.total);
    setHtml($("#teams-grid"), html`${page.items.length ? page.items.map((team) => html`
    <article class="team-directory-row">
      <span class="agent-card-avatar ${roleColor({ color: extensionAvatarColor(team.name) })}" aria-hidden="true">${Array.from(team.name)[0] || ''}</span>
      <div class="team-row-copy"><h3><button type="button" class="team-row-open" title="${team.name}" data-edit-team="${team.id}" aria-label="${$t("编辑团队 {0}",
        [team.name])}">${team.name}</button></h3><p title="${team.mission || ''}">${team.mission || $t("（未填写使命）")}</p></div>
      <div class="team-row-members"><div class="team-member-stack" aria-hidden="true">${team.members.slice(0,
        5).map((agent) => html`<span class="stack-avatar ${roleColor(agent)}" title="${agent.name}">${initialsOf(
        agent)}</span>`)}${team.members.length > 5 ? html`<span class="stack-avatar team-member-overflow">+${team.members.length - 5}</span>` : ''}</div><p title="${team.members.map(agent =>
          agent.name).join(', ')}">${team.members.map(agent => agent.name).join(', ') || $t("暂无成员")}</p></div>
      <span class="team-row-status" data-status="${team.status === 'active' ? 'active' : 'disabled'}">${team.status === 'active' ? $t("启用@@status") : $t("停用@@status")}</span>
      <div class="team-row-actions"><button class="small-button" data-chat-team="${team.id}">${$t("群聊")}</button>${actionMenu(html`<button class="small-button" data-edit-team="${team.id}">${$t(
        "编辑团队")}</button><button class="small-button" data-new-team-task="${team.id}"${team.status==='active'?'':html` disabled title="${$t("请先启用团队")}"`}>${$t("用此团队新建任务")}</button><button
        class="small-button danger" data-delete-team="${team.id}">${$t("删除团队")}</button>`, $t("团队更多操作"))}</div>
    </article>`) : query ? html`<div class="directory-empty" role="status"><strong>${$t("没有匹配的团队")}</strong>${$t("请调整搜索条件。")}</div>` : html`<div class="directory-empty" role="status"><strong>${$t(
      "还没有团队")}</strong>${$t("点击右上角「创建团队」添加。")}</div>`}`);
    renderListPager("teams", page);
  }

  /* ---------- 工作流管理 ---------- */
  /** Show workflow templates and their available directory actions. */
  function renderWorkflows() {
    disposeWorkflowGraphs("templates");
    const host = $("#workflows-grid");
    closeFloatingLists(host);
    const query = ($("#workflows-search")?.value || "").trim().toLocaleLowerCase();
    const page = state.directoryPages?.workflows || paginate([],1); state.listPages.workflows = page.page;
    setTitleCount('workflows', page.total);
    setHtml(host, html`${page.items.length ? page.items.map((template) => {
      const referenceCount = template.referenceCount || 0;
      const connections = workflowConnections(template);
      const conditionCount = template.nodes.filter(node => node.type === 'condition').length;
      const usage = $t("{0} 个节点{1}{2}", [template.nodes.length, conditionCount ? ` · ${$t("{0} 个条件", [conditionCount])}` : '', referenceCount ? ` · ${$t("被 {0} 个任务使用",
        [referenceCount])}` : ` · ${$t("未被使用")}`]);
      const updatedAt = template.updatedAt || template.createdAt;
      const updated = updatedAt ? $t("{0}更新", [new Date(updatedAt).toLocaleDateString(intlLocale(), { month: 'long', day: 'numeric' })]) : $t("未记录更新时间");
      const deleteAction = !referenceCount ? html`<button class="small-button danger" data-delete-workflow="${template.id}">${$t("删除")}</button>` : "";
      return html`
    <article class="workflow-directory-card">
      <header><h3><button class="workflow-title-button" title="${template.name}" data-edit-workflow="${template.id}" aria-label="${$t("编辑工作流：{0}",
        [template.name])}">${template.name}</button></h3>${template.system ? html`<span class="workflow-builtin">${$t("内置")}</span>` : ''}${actionMenu(html`<button class="small-button"
        data-workflow-details="${template.id}">${$t(
          "查看详情")}</button><button class="small-button" data-edit-workflow="${template.id}">${$t("编辑")}</button>${deleteAction}`, $t("工作流更多操作"))}</header>
      <p class="workflow-card-description">${template.description || $t("尚未填写说明")}</p>
      <div class="flow-mini" aria-label="${$t("节点预览；完整分支请查看详情")}">${template.nodes.map((node, index) => html`${index ? html`<span class="flow-mini-link" data-connected="${String(connections.some(
        edge =>
        edge.source === template.nodes[index - 1].id && edge.target === node.id))}" aria-hidden="true"></span>` : ''}<span class="flow-mini-node" data-type="${node.type === 'condition' ?
          'condition' : 'process'}" title="${node.title}">${node.type === 'condition'
          ? html`<span aria-hidden="true">◇ </span>` : ''}${node.title}</span>`)}</div>
      <footer><span class="workflow-card-usage" aria-label="${usage}"><span>${$t("{0} 个节点{1}", [template.nodes.length, conditionCount ? ` · ${$t("{0} 个条件",
        [conditionCount])}` : ''])}</span><span>${referenceCount ? $t("被 {0} 个任务使用", [referenceCount]) : $t("未被使用")}</span></span><time${updatedAt ? html` datetime="${updatedAt}" title="${exactTime(
        updatedAt)}"` : ''}>${updated}</time></footer>
   </article>`;
    }) : query ? html`<div class="directory-empty" role="status"><strong>${$t("没有匹配的工作流")}</strong>${$t("请调整搜索条件。")}</div>` : html`<div class="directory-empty" role="status"><strong>${$t(
      "还没有工作流")}</strong>${$t("创建一个工作流，再把它用于新任务。")}</div>`}`);
    renderListPager("workflows", page);
  }

  /** Open the read-only workflow diagram and node descriptions. */
  function workflowDetails(template, { frozen = false } = {}) {
    openModal(html`<h2>${template.name}</h2><p class="modal-intro">${template.description || $t("工作流定义团队的职责与预期交接；项目经理根据实际交付推进协作。")}</p>
    ${frozen ? html`<p class="field-hint">${$t("本任务创建时的工作流快照 · 只读")}</p>` : workflowDiagramCanvas("details", template.id, $t("职责交接总览"), "workflow-template-viewport")}
    <div class="workflow-detail-body"><nav class="workflow-detail-nav" aria-label="${$t("工作流节点")}">${template.nodes.map((node,
      index) => html`<button type="button" data-detail-node="${node.id}"><span>${String(index + 1).padStart(
        2, "0")}</span><div><strong>${node.title}</strong></div></button>`)}</nav><section id="workflow-node-detail" aria-live="polite"></section></div>
    <div class="form-actions"><button class="ghost-button" data-close-modal>${$t("关闭")}</button>${frozen ? "" : html`<button class="primary-button" data-edit-workflow="${template.id}">${$t(
      "编辑工作流")}</button>`}</div>`);
    const content = $("#modal-content");
    content.closest(".modal")?.classList.add("workflow-detail-modal");
    const showNode = (id) => {
      const node = template.nodes.find((item) => item.id === id);
      if (!node) return;
      content.querySelectorAll("[data-detail-node]").forEach((button) => button.setAttribute("aria-current", String(button.dataset.detailNode === id)));
      const outgoing=workflowConnections(template).filter(edge=>edge.source===node.id);
      const names = (ids) => (ids || []).map((value) => template.nodes.find((item) => item.id === value)?.title || value).join("、");
      setHtml($("#workflow-node-detail"), html`<h3>${node.title}</h3><dl>
      <dt>${$t("节点类型")}</dt><dd>${node.type==='condition'?$t("条件节点"):$t("流程节点")}</dd><dt>${$t("节点说明")}</dt><dd>${node.description || $t("未填写")}</dd><dt>${$t("人员需求")}</dt><dd>${
        node.staffingGuidance || node.ownerRole || $t("根据交付定义选择")}</dd>
      <dt>${$t("职责与交付目标")}</dt><dd>${node.deliverable || $t("尚未填写交付目标，请编辑补充。")}</dd>
      <dt>${$t("前置交接")}</dt><dd>${names(node.dependsOn) || $t("起始职责，无前置依赖")}</dd>
      <dt>${$t("接收上下文")}</dt><dd>${names(node.handoffFrom?.length ? node.handoffFrom : node.dependsOn) || $t("任务需求与团队共享上下文")}</dd>
      <dt>${$t("工作目录")}</dt><dd class="path-mono">${(node.artifactPaths || []).join("\n") || $t("按节点交付要求组织文件")}</dd>
      <dt>${node.type==='condition'?$t("条件分支"):$t("后续协作")}</dt><dd>${outgoing.length ? outgoing.map(edge=>html`<div class="workflow-detail-handoff"><strong>${names([edge.target])}</strong>${
        edge.condition ? html`<p>${$t("条件：{0}", [edge.condition])}</p>` : ''}${edge.description ? html`<p>${edge.description}</p>` : ''}</div>`) : $t("由项目经理安排下一步")}</dd></dl>
      <p class="field-hint">${$t("接收方依据自己的目标检查交接是否充分；有疑问可咨询任意相关成员，必要时向人类澄清。箭头不是不可回退的状态锁。")}</p>`);
    };
    content.querySelectorAll("[data-detail-node]").forEach((button) => button.addEventListener("click", () => showNode(button.dataset.detailNode)));
    showNode(template.nodes[0]?.id);
    if (!frozen) mountWorkflowDiagram("details", template.id, template);
  }

  /* ---------- 数字员工 ---------- */
  /** Display employee identities, capabilities and directory actions. */
  function renderAgents() {
    closeFloatingLists($("#agents-grid"));
    const header=$('#agents-header-actions');
    if(header && !header.querySelector('.employee-layout-switch'))insertHtml(header, 'afterbegin',
      html`<div class="employee-layout-switch" role="group" aria-label="${$t("员工展示方式")}"><button type="button" class="small-button" data-employee-layout="grid" aria-label="${$t("卡片视图")}" title="${
      $t("卡片视图")}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14"
      y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></button><button type="button" class="small-button"
      data-employee-layout="list" aria-label="${$t("列表视图")}" title="${$t("列表视图")}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
      aria-hidden="true"><path d="M8 5h13M8 12h13M8 19h13M3 5h1m-1 7h1m-1 7h1"/></svg></button></div>`);
    header?.querySelectorAll('[data-employee-layout]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.employeeLayout===(state.employeeLayout || 'grid'))));
    $('#agents-grid').classList.toggle('employee-list-layout',state.employeeLayout==='list');
    const toolbar=$('#agents-view .directory-toolbar');
    if(toolbar && !toolbar.querySelector('.employee-directory-summary'))insertHtml(toolbar, 'beforeend', html`<span class="employee-directory-summary"></span>`);
    if(toolbar){const employees=state.catalogReferences?.agents;toolbar.querySelector('.employee-directory-summary').textContent=employees?$t("{0} 位可用 · {1} 位已停用", [employees.filter(agent=>
      agent.status==='active').length, employees.filter(agent=>agent.status==='inactive').length]):'';}
    const query = ($("#agents-search").value || "").trim().toLowerCase();
    const roleSelect = $("#agents-role-filter"), selectedRole = roleSelect.value;
    setHtml(roleSelect, html`<option value="">${$t("全部角色")}</option>${state.roles.map(role=>html`<option value="${role.id}">${role.name}</option>`)}`);
    roleSelect.value = state.roles.some(role=>role.id===selectedRole) ? selectedRole : '';
    const filtered = state.agents.filter(agent => (!roleSelect.value || agent.roleIds?.includes(roleSelect.value)) && `${agent.name} ${agent.description || ""} ${(agent.capabilities
      || []).join(" ")}`.toLowerCase().includes(query));
    const page = state.directoryPages?.agents || paginate([],1); state.listPages.agents = page.page;
    setTitleCount('agents', page.total);
    const cardIcon = paths => html`<svg class="employee-card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"
      aria-hidden="true">${paths}</svg>`;
    const listHead = state.employeeLayout === 'list' ? html`<div class="employee-list-head" aria-hidden="true"><span></span><span>${$t("姓名")}</span><span>${$t("角色")}</span><span>${$t(
      "运行时")}</span><span>${$t("状态")}</span><span>${$t("操作")}</span></div>` : '';
    setHtml($("#agents-grid"), html`${page.items.length || listHead ? html`${listHead}${page.items.map((agent) => {
      const roles = (agent.roleIds || []).map(id => state.roles.find(role => role.id === id)?.name || $t("（角色不存在）")).join("、");
      const runtime = `${providerLabel(agent)}${agent.runtime?.model ? " · " + agent.runtime.model : ""}${agent.runtime?.profile ? " · profile: " + agent.runtime.profile : ""}`;
      const pluginCount = new Set([...(agent.runtime?.extensionSelection?.pluginIds || []), ...(agent.inheritedExtensionSelection?.pluginIds || [])]).size;
      const mcpCount = new Set([...(agent.runtime?.extensionSelection?.mcpIds || []), ...(agent.inheritedExtensionSelection?.mcpIds || [])]).size;
      return html`
    <div class="agent-card employee-card${agent.status === 'active' ? '' : ' is-disabled'}">
      <div class="agent-card-top">
        <div class="agent-card-avatar ${roleColor(agent)}">${initialsOf(agent)}</div>
        <div class="agent-card-identity"><h3><button class="text-action" data-agent-detail="${agent.id}" title="${agent.name}">${agent.name}</button></h3><div class="role" title="${roles || $t(
          "未绑定角色")}">${roles ? $t("角色：{0}", [roles]) : $t("未绑定角色")}</div></div>
        <div class="employee-card-badges">${agent.status === "active" ? "" : html`<span class="agent-status" data-status="inactive">${$t("已停用")}</span>`}</div>
      </div>
      <p title="${[agent.description, ...(agent.capabilities || [])].filter(Boolean).join('\n')}">${agent.description || $t("（未填写简介）")}</p>
      <div class="employee-card-footer">
        <div class="agent-runtime employee-runtime-summary"><span title="${runtime}">${cardIcon(html`<rect x="6" y="6" width="12" height="12" rx="2"/><path
          d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>`)}<span>${runtime}</span></span>${pluginCount ? html`<span title="${$t("插件 {0}", [pluginCount])}" aria-label="${$t("插件 {0}",
          [pluginCount])}">${cardIcon(html`<path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8m6 9v4"/>`)}${pluginCount}</span>` : ''}${mcpCount ? html`<span title="MCP ${mcpCount}" aria-label="MCP ${
          mcpCount}">${cardIcon(
          html`<circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><path d="M9 6h6M7.5 9l3 6m6-6-3 6"/>`)}${mcpCount}</span>` : ''}</div>
        <div class="directory-card-actions">${agent.status==='active'?html`<button class="small-button primary" data-chat-agent="${agent.id}">${htmlSlots($t("{0}对话"),
          cardIcon(html`<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/>`))}</button>`:html`<button class="small-button primary" data-agent-status="${
            agent.id}" data-status="active">${$t("启用")}</button>`}${actionMenu(html`<button class="small-button" data-edit-agent="${agent.id}">${$t("编辑")}</button><button class="small-button"
            data-clone-agent="${agent.id}">${$t("复制为新员工")}</button><button class="small-button" data-agent-status="${agent.id}" data-status="${agent.status==='active'?'inactive':'active'}">${
            agent.status==='active'?$t("停用"):$t("启用")}</button><button class="small-button danger" data-delete-agent="${agent.id}">${$t("删除")}</button>`, $t("员工更多操作"))}</div>
      </div>
    </div>`;
    })}` : (query || roleSelect.value ? html`<div class="directory-empty" role="status"><strong>${$t("没有匹配的数字员工")}</strong>${$t(
      "请调整搜索条件。")}</div>` : html`<div class="directory-empty" role="status"><strong>${$t("还没有数字员工")}</strong>${$t("点击右上角「创建数字员工」添加。")}</div>`)}`);
    renderListPager("agents", page);
  }

  /* ---------- 角色 ---------- */
  /** Display role descriptions and associated employees. */
  function renderRoles() {
    const query = ($("#roles-search").value || "").trim().toLowerCase();
    const filtered = state.roles.filter(role => `${role.name} ${role.prompt || ""}`.toLowerCase().includes(query));
    const page = state.directoryPages?.roles || paginate([],1); state.listPages.roles = page.page;
    setTitleCount('roles', page.total);
    setHtml($("#roles-grid"), html`${page.items.map(role => {
      const employees = (state.catalogReferences?.agents || []).filter(agent=>agent.roleIds?.includes(role.id));
      const timestamp = role.updatedAt || role.createdAt;
      return html`<article class="role-directory-row"><button type="button" class="role-row-open" data-edit-role="${role.id}" aria-label="${$t("编辑角色 {0}", [role.name])}">
      <span class="agent-card-avatar color-system" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="5"
        width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M6 16v-1a3 3 0 0 1 6 0v1m3-7h3m-3 4h3"/></svg></span>
      <span class="agent-card-identity" title="${role.name}"><strong>${role.name}</strong></span>
      <span class="role-row-prompt" title="${role.prompt}">${role.prompt}</span>
      <span class="directory-avatar-stack" aria-label="${employees.length ? $t("绑定员工：{0}", [employees.map(agent=>agent.name).join('、')]) : $t("未绑定员工")}">${employees.slice(0,
        5).map(agent=>html`<span class="agent-card-avatar ${roleColor(agent)}" title="${agent.name}">${initialsOf(agent)}</span>`)}${employees.length>5
        ?html`<span class="directory-avatar-overflow">+${employees.length-5}</span>`:''}</span>
      <time title="${(role.updatedAt?`${$t("更新于")} `:`${$t("创建于")} `)+exactTime(timestamp)}">${timestamp ? timeAgo(timestamp) : '—'}</time>
    </button>${actionMenu(html`<button class="small-button" data-edit-role="${role.id}">${$t("编辑")}</button><button class="small-button" data-clone-role="${role.id}">${$t(
      "复制角色")}</button><button class="small-button danger" data-delete-role="${role.id}">${$t("删除")}</button>`, $t("角色更多操作"))}</article>`;
    })}`);
    $("#roles-grid").hidden = !page.items.length;
    $("#roles-empty").hidden = Boolean(page.items.length);
    setHtml($("#roles-empty"), html`${query ? html`<strong>${$t("没有匹配的角色")}</strong>${$t("请调整搜索条件。")}` : html`<strong>${$t("还没有角色")}</strong>${$t("创建角色后，可在员工中绑定。")}`}`);
    renderListPager("roles", page);
  }

  /** Edit a role while retaining its draft across related dialogs. */
  function roleModal(existing = null, {draft = null} = {}) {
    const initial=existing || draft;
    const employees=(state.catalogReferences?.agents || []).filter(agent=>agent.roleIds?.includes(existing?.id));
    openModal(html`
    <header class="directory-detail-header"><h2>${existing ? $t("编辑角色") : $t("创建角色")}</h2><button type="button" class="ghost-button" data-close-modal aria-label="${$t("关闭角色编辑")}">×</button></header>
    <form id="role-form" novalidate>
      <div class="form-field full"><label>${$t("名称")} <b>*</b></label><input name="name" maxlength="80" value="${initial?.name || ""}" placeholder="${$t(
        "例如：事实核查员")}" /><div class="field-error"></div></div>
      <div class="form-field full"><label>${$t("共用系统提示词")} <b>*</b> <span class="role-prompt-count" aria-live="polite"></span></label><textarea name="prompt" rows="12" placeholder="${$t(
        "绑定此角色的员工，在沟通与任务执行中都会把这段文字并入应用系统指令")}">${initial?.prompt || ""}</textarea><div class="field-error"></div></div>
      <div id="role-market-selection"></div>
      <section class="role-usage-note"><strong><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12"
        r="9"/><path d="M12 10v6m0-9v.01"/></svg>${employees.length ? $t("{0} 位员工绑定此角色", [employees.length]) : $t("尚无员工绑定此角色")}</strong>${employees.length?html`<div class="directory-person-chips">${
        employees.map(agent=>html`<span><span class="agent-card-avatar ${roleColor(agent)}">${initialsOf(agent)}</span>${agent.name}</span>`)}</div>`:''}<p>${$t(
        "员工继承角色的提示词、插件和 MCP。修改只影响新任务与后续沟通，已冻结的任务记录保持不变。")}</p></section>
      <div class="form-actions">
        ${existing?html`<button type="button" class="ghost-button danger role-delete" data-delete-role="${existing.id}">${$t("删除角色")}</button>`:''}
        <button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>
        <button type="submit" class="primary-button">${existing ? $t("保存修改") : $t("创建角色")}</button>
      </div>
    </form>`, {drawer:true});
    const form = $("#role-form");
    form.closest('.modal').classList.add('role-config-modal','detail-drawer');
    const updateCount=()=>{form.querySelector('.role-prompt-count').textContent=$t("{0} 字", [Array.from(form.prompt.value).length]);};
    form.prompt.addEventListener('input',updateCount);updateCount();
    const extensions=marketplaceUI.select($("#role-market-selection"),initial || {},null);
    form.querySelectorAll(".form-field").forEach((field, index) => {
      const input = field.querySelector("input,textarea"), label = field.querySelector("label");
      if (input && label && !label.htmlFor) { input.id ||= `role-field-${index}`; label.htmlFor = input.id; }
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearInvalid(form);
      let valid = true;
      if (!form.name.value.trim()) { setInvalid(form.name, $t("请填写角色名称。")); valid = false; }
      if (!form.prompt.value.trim()) { setInvalid(form.prompt, $t("请填写共用系统提示词。")); valid = false; }
      if (!valid) return;
      try {
        await api(existing ? `/api/roles/${existing.id}` : "/api/roles", { method: existing ? "PUT" : "POST", body: JSON.stringify({ name: form.name.value, prompt: form.prompt.value,
          extensionSelection:extensions.value() }) });
        closeModal();
        toast(existing ? $t("角色「{0}」已更新。", [form.name.value.trim()]) : $t("角色「{0}」已创建。", [form.name.value.trim()]));
        await refresh();
      } catch (error) { toast(error.message, true); }
    });
  }

  const newRoleModal = () => roleModal();

  /** Mount the workflow editor and dispose it when the dialog closes. */
  function workflowModal(template = null) {
    openModal(html`<form id="workflow-form" novalidate><header class="workflow-editor-topbar"><button type="button" class="ghost-button workflow-back" data-close-modal aria-label="${$t(
      "返回工作流")}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path
      d="m14 6-6 6 6 6"/></svg></button><h2 class="workflow-editor-heading" aria-label="${template ? $t("编辑工作流") : $t("新建工作流")}"><input id="workflow-name" name="workflowName" aria-label="${$t(
      "工作流名称")}" aria-required="true" value="${template?.name || ''}" placeholder="${$t("新建工作流")}" /></h2><span class="workflow-save-state" role="status">${template?$t("已保存"):$t(
      "新工作流")}</span><div class="workflow-editor-top-actions"><button type="button" class="ghost-button" data-flow-action="preview" aria-pressed="false">${$t("文本预览")}</button><button type="button"
      class="small-button" data-close-modal>${$t("放弃")}</button><button type="submit" class="primary-button" aria-label="${template ? $t("保存工作流") : $t("创建工作流")}">${$t(
      "保存")} <kbd>⌘S</kbd></button></div></header><div id="workflow-canvas-editor"></div></form>`);
    const form = $('#workflow-form');
    form.closest('.modal').classList.add('workflow-editor-modal');
    form.closest('.modal').toggleAttribute('data-native-chrome', Boolean(window.batonDesktop));
    const editor = createWorkflowEditor($('#workflow-canvas-editor'), {workflow:template || {},loadVendor,nameInput:$('#workflow-name'),onChange:dirty=>{
      const status=form.querySelector('.workflow-save-state');status.textContent=dirty?$t("有未保存的更改"):template?$t("已保存"):$t("新工作流");status.classList.toggle('is-dirty',dirty);}});
    form.querySelector('[data-flow-action=preview]').onclick = () => editor.togglePreview();
    form.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault();
      form.requestSubmit(form.querySelector('[type=submit]')); } });
    session.modalCancel = () => editor.dispose();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button=form.querySelector('[type=submit]'), errorBox=form.querySelector('.workflow-editor-error');
      if(button.disabled)return;
      let payload;
      try {payload=editor.value();if(!payload.name)throw new Error($t("请填写工作流名称。"));if(!payload.nodes.length)throw new Error($t("请添加至少一个节点。"));
        if(payload.nodes.some(node=>!node.title.trim()))throw new Error($t("请填写节点名称。"));}
      catch(error){errorBox.textContent=error.message;errorBox.hidden=false;return;}
      button.disabled=true;
      try {
        await api(template ? `/api/workflow-templates/${template.id}` : '/api/workflow-templates', {method:template?'PUT':'POST',body:JSON.stringify(payload)});
        if(form.isConnected)closeModal();
        toast(template?$t("工作流已更新，新任务使用此版本。"):$t("工作流已创建。"));await refresh();
      }catch(error){if(form.isConnected){errorBox.textContent=error.message;errorBox.hidden=false;}}
      finally{if(form.isConnected)button.disabled=false;}
    });
  }

  /** Edit an employee's profile, roles, runtime and extension selection. */
  async function agentModal(existing = null, {draft = null} = {}) {
    let profiles, roles;
    try { [profiles, roles] = await Promise.all([api('/api/settings/runtime-profiles').then(result => result.profiles), api('/api/roles').then(result => result.roles)]); }
    catch (error) { toast($t("配置读取失败：{0}", [error.message]), true); return; }
    if (!profiles.length) { toast($t("Runtime 配置不可用，请在设置中检查。"), true); return; }
    const initial=existing || draft;
    const runtime = initial?.runtime || {};

    openModal(html`
    <h2>${existing ? $t("编辑数字员工") : $t("创建数字员工")}</h2>
    <p class="modal-intro">${$t("数字员工可加入团队并承担工作流节点；修改仅影响后续新任务和沟通。")}</p>
    <form id="agent-form" novalidate>
      <div class="employee-identity-row"><div class="form-field"><label>${$t("名称")} <b>*</b></label><input name="name" value="${initial?.name || ""}" placeholder="${$t(
        "例如：周航")}" /><div class="field-error"></div></div><fieldset class="employee-status-choice"><legend>${$t("状态")}</legend><label class="directory-enabled-control"><input type="checkbox"
        data-enabled-toggle ${!initial || initial.status==='active'?'checked':''}>${$t("可用")}</label><input type="hidden" name="status" value="${initial?.status==='inactive'?
        'inactive':'active'}"></fieldset></div>
      <div class="employee-properties-row"><div class="form-field"><label for="employee-runtime-profile">${$t("Runtime 配置")} <b>*</b></label><select id="employee-runtime-profile"
        name="runtimeProfileId">${profiles.map(item => html`<option value="${item.id}" ${!item.enabled && item.id !== runtime.profileId
        ? 'disabled' : ''} ${item.id === runtime.profileId ? 'selected' : ''}>${runtimeLabel(item.provider)}${item.enabled ? '' : $t("（已停用）")}</option>`)}</select></div></div>
      <p class="field-hint">${$t("Runtime 在设置中管理和测试；停用不改写冻结任务与沟通。插件和 MCP 按员工独立选择。")}</p>
      <div class="form-field full" id="employee-role-selection"></div>
      <div class="form-field full"><label>${$t("系统提示词（职责与协作边界）")}</label><textarea name="systemPrompt" rows="8">${initial?.systemPrompt || ""}</textarea></div>
      <div class="form-field full"><label>${$t("简介")}</label><textarea name="description" placeholder="${$t("擅长什么、能解决哪些问题、何时应咨询这位员工")}">${initial?.description || ""}</textarea></div>
      <div class="form-field full"><label>${$t("能力标签（每行一条）")}</label><textarea name="capabilities" rows="3">${(initial?.capabilities || []).join("\n")}</textarea></div>
      <div class="form-field full" id="employee-market-selection"></div>
      <div class="form-actions">
        <button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>
        <button type="submit" class="primary-button">${existing ? $t("保存修改") : $t("创建数字员工")}</button>
      </div>
    </form>`);
    const roleSelection=createEmployeeMultiSelect($('#employee-role-selection'),{id:'employee-role',label:$t("绑定角色（可多选）"),placeholder:$t("搜索并添加角色"),items:roles,selectedIds:initial?.roleIds || [],
      detail:role=>html`<small>${role.id}</small>`});
    const form = $("#agent-form");
    form.querySelector('[data-enabled-toggle]').onchange=event=>{form.elements.status.value=event.target.checked?'active':'inactive';};
    const capabilityField=form.capabilities.closest('.form-field'),capabilityInput=document.createElement('input'),capabilityPicker=document.createElement('div');
    capabilityPicker.className='employee-capability-picker';capabilityInput.id='employee-capability-input';capabilityInput.placeholder=$t("输入后回车添加");capabilityInput.setAttribute('aria-label',
      $t("添加能力标签"));form.capabilities.hidden=true;capabilityField.querySelector('label').htmlFor=capabilityInput.id;capabilityField.querySelector('label').textContent=$t("能力标签");
      capabilityField.append(capabilityPicker);
    const renderCapabilities=()=>{setHtml(capabilityPicker, html`${form.capabilities.value.split(/\r?\n/).filter(Boolean).map((value,
      index)=>html`<span>${value}<button type="button" data-remove-capability="${index}" aria-label="${$t("移除能力 {0}", [value])}">×</button></span>`)}`);
      capabilityPicker.append(capabilityInput);};
    const addCapability=()=>{const value=capabilityInput.value.trim();if(value){const values=form.capabilities.value.split(/\r?\n/).filter(Boolean);if(!values.includes(value))values.push(value);
      form.capabilities.value=values.join('\n');capabilityInput.value='';renderCapabilities();}};
    capabilityInput.onkeydown=event=>{if(event.key==='Enter' && !event.isComposing){event.preventDefault();addCapability();}};
    capabilityPicker.onclick=event=>{const button=event.target.closest('[data-remove-capability]');if(button){const values=form.capabilities.value.split(/\r?\n/).filter(Boolean);
      values.splice(Number(button.dataset.removeCapability),1);form.capabilities.value=values.join('\n');renderCapabilities();capabilityInput.focus();}};form.addEventListener('submit',addCapability,
      true);renderCapabilities();
    const body=form.querySelector('.modal-scroll'),main=document.createElement('div');main.className='employee-edit-main';
    const sections=[['identity',$t("基本信息"),[form.querySelector('.employee-identity-row'),form.description.closest('.form-field'),form.capabilities.closest('.form-field')]],['responsibility',
      $t("职责与提示词"),[form.querySelector('#employee-role-selection'),form.systemPrompt.closest('.form-field')]],['runtime',$t("运行配置"),[form.querySelector('.employee-properties-row'),
      form.querySelector('.employee-properties-row + .field-hint')]],['tools',$t("工具"),[form.querySelector('#employee-market-selection')]]];
    for(const [id,label,nodes] of sections){const section=document.createElement('section');section.id='employee-section-'+id;setHtml(section, html`<h3 class="employee-section-title">${label}</h3>`);
      nodes.forEach(node=>section.append(node));main.append(section);}
    const nav=document.createElement('nav');nav.className='employee-section-nav';nav.setAttribute('aria-label',$t("员工配置分区"));setHtml(nav, html`${sections.map(([id,label],
      index)=>html`<button type="button" class="text-action" data-form-section="employee-section-${id}" aria-current="${String(index===0?'location':'false')}">${label}</button>`)}`);
    body.classList.add('employee-edit-layout');body.append(nav,main);
    nav.onclick=event=>{const button=event.target.closest('[data-form-section]');if(button){document.getElementById(button.dataset.formSection)?.scrollIntoView({block:'start',behavior:'instant'});
      nav.querySelectorAll('button').forEach(item=>item.setAttribute('aria-current',item===button?'location':'false'));}};
    main.onscroll=()=>{const current=[...main.children].reverse().find(section=>section.offsetTop<=main.scrollTop+main.offsetTop+24) || main.firstElementChild;
      nav.querySelectorAll('button').forEach(button=>button.setAttribute('aria-current',button.dataset.formSection===current.id?'location':'false'));};
    form.closest(".modal").classList.add("employee-config-modal");
    form.querySelectorAll(".form-field").forEach((field, index) => {
      const input = field.querySelector("input,textarea,select"), label = field.querySelector("label");
      if (input && label && !label.htmlFor) { input.id ||= `employee-field-${index}`; label.htmlFor = input.id; }
    });
    let provider = profiles.find(item => item.id === form.elements.runtimeProfileId.value).provider;
    const controls = document.createElement('div');
    controls.className = 'employee-properties-row';
    setHtml(controls, html`<div class="form-field"><label for="employee-model">${$t("模型")}</label>
      <select id="employee-model"></select><input id="employee-custom-model" aria-label="${$t("模型名字")}" autocomplete="off" hidden /></div>
      <div class="form-field"><label for="employee-effort">${$t("思考等级")}</label><select id="employee-effort"></select></div>
      <p class="field-hint" role="status"></p>`);
    form.querySelector('.employee-properties-row').after(controls);
    const model = controls.querySelector('#employee-model'), effort = controls.querySelector('#employee-effort');
    const manual = controls.querySelector('#employee-custom-model'), status = controls.querySelector('[role=status]');
    const customOption = new Option($t("自定义"), '');
    const isCustom = () => model.selectedOptions[0] === customOption;
    const selectedModel = () => isCustom() ? manual.value.trim() : model.value;
    function renderModels(value, custom = false) {
      const profile = currentProfile();
      const choices = (catalog?.models || []).map(item => new Option(item.label || item.id, item.id));
      model.replaceChildren(new Option(profile.model ? `${$t("默认")} · ${profile.model}` : $t("默认"), ''), ...choices, customOption);
      if ((value && !choices.some(option => option.value === value)) || custom) {
        customOption.selected = true;
        manual.value = value;
      } else model.value = value;
      manual.hidden = !isCustom();
    }
    let catalog = null, request = 0;
    const currentProfile = () => profiles.find(item => item.id === form.elements.runtimeProfileId.value);
    function renderEfforts(selected) {
      const profile = currentProfile();
      const {options} = runtimeEffortOptions(profile.provider, selectedModel() || profile.model, catalog);
      effort.replaceChildren(...options.map(({value, label}) =>
        new Option(value ? label : profile.effort ? `${$t("默认")} · ${profile.effort}` : $t("默认"), value)));
      if (selected && !catalog && profile.provider === 'opencode' && !options.some(item => item.value === selected)) {
        effort.add(new Option(selected, selected));
      }
      effort.value = selected;
      if (effort.selectedIndex < 0) effort.value = '';
    }
    async function loadModels(initialModel, selectedEffort) {
      const sequence = ++request, profile = currentProfile();
      catalog = null;
      manual.value = '';
      renderModels(initialModel);
      renderEfforts(selectedEffort);
      status.textContent = $t("模型列表：正在加载…");
      try {
        const result = await api(`/api/settings/runtime-profiles/models?provider=${encodeURIComponent(profile.provider)}`);
        if (sequence !== request || !form.isConnected) return;
        const value = selectedModel();
        const editingCustom = isCustom() && document.activeElement === manual;
        catalog = result;
        renderModels(value, editingCustom);
        renderEfforts(effort.value);
        status.textContent = '';
      } catch (error) {
        if (sequence === request) status.textContent = $t("模型列表加载失败：{0}；仍可手工输入模型名。", [error.message]);
      }
    }
    model.addEventListener('change', () => {
      manual.hidden = !isCustom();
      if (isCustom()) manual.focus();
      renderEfforts(effort.value);
    });
    manual.addEventListener('input', () => renderEfforts(effort.value));
    void loadModels(runtime.modelOverride || '', runtime.effortOverride || '');
    const selection = marketplaceUI.select($("#employee-market-selection"), runtime, provider);
    form.elements.runtimeProfileId.addEventListener("change", () => {
      provider = profiles.find(item => item.id === form.elements.runtimeProfileId.value).provider;
      void loadModels('', '');
      selection.provider(provider);
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearInvalid(form);
      let extensionSelection;
      try { extensionSelection = selection.value(); } catch (error) { toast(error.message, true); return; }
      let valid = true;
      if (!form.name.value.trim()) { setInvalid(form.name, $t("请填写名称。")); valid = false; }


      if (!valid) return;
      const data = new FormData(form);
      const input = Object.fromEntries(data);
      input.capabilities = String(data.get("capabilities") || "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
      if(draft?.kind)input.kind=draft.kind;
      input.roleIds = roleSelection.value();
      input.runtime = {
        profileId: data.get("runtimeProfileId"),
        modelOverride: selectedModel(),
        effortOverride: effort.value,
        extensionSelection
      };
      delete input.runtimeProfileId;
      delete input.provider;
      delete input.executable;
      try {
        await api(existing ? `/api/agents/${existing.id}` : "/api/agents", { method: existing ? "PUT" : "POST", body: JSON.stringify(input) });
        closeModal();
        toast(existing ? $t("数字员工「{0}」已更新并绑定 {1} Runtime。", [input.name, runtimeLabel(provider)]) : $t("数字员工「{0}」已创建并绑定 {1} Runtime。", [input.name, runtimeLabel(provider)]));
        await refresh();
      } catch (error) { toast(error.message, true); }
    });
  }

  const newAgentModal = () => agentModal();

  /** Confirm a directory record deletion and retain errors for retry. */
  function configurationDeletionModal(kind, id) {
    const item = (kind === "agent" ? state.agents : kind === "role" ? state.roles : state.teams).find(item => item.id === id);
    if (!item) return toast($t("配置不存在，请刷新列表。"), true);
    const title = kind === "agent" ? $t("删除数字员工") : kind === "role" ? $t("删除角色") : $t("删除团队");
    const hint = kind === "role"
      ? $t("仍有员工绑定（含停用员工）时会拒绝删除并列出绑定员工，请先在员工中解除绑定；已冻结任务中的角色提示词快照保留，历史仍可核验。")
      : kind === "agent" ? $t("从当前员工、团队与群聊中移除；在途任务继续执行，历史对话保留。") : $t("仅删除团队标识，任务与已创建群聊的成员及历史保留。");
    openModal(html`<h2>${title}</h2><p class="modal-intro">${$t("确认删除「{0}」？此操作不可恢复。",
      [item.name])}</p><p class="field-hint">${hint}</p><p data-delete-error role="alert"></p><div class="form-actions"><button class="ghost-button" data-close-modal>${$t(
      "取消")}</button><button class="small-button danger" data-confirm-configuration-delete>${title}</button></div>`);
    const button = $("[data-confirm-configuration-delete]"), message = $("[data-delete-error]");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await api(`/api/${kind === "agent" ? "agents" : kind === "role" ? "roles" : "teams"}/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" }); if (button.isConnected) closeModal();
        toast(kind === "agent" ? $t("数字员工已删除。") : kind === "role" ? $t("角色已删除。") : $t("团队已删除。")); await refresh(); }
      catch (error) { if (button.isConnected) { message.textContent = error.message; button.disabled = false; } else toast(error.message, true); }
    });
  }

  /** Limit matching employees and exclude unavailable or selected entries. */
  function employeeSearchResults(agents, query, selectedIds, limit = 20) {
    const term = query.trim().toLocaleLowerCase();
    if (!term) return [];
    return agents.filter(agent => agent.status === "active" && !selectedIds.has(agent.id) &&
      [agent.name, agent.description, ...(agent.capabilities || [])].join(" ").toLocaleLowerCase().includes(term)).slice(0, limit);
  }

  /** Bind search and selection to the employee picker in the form. */
  function mountEmployeePicker(host, { agents, selectedIds, name, inputId, multiple }) {
    const selected = new Set(selectedIds);
    host.classList.add("employee-picker");
    setHtml(host, html`<div class="employee-search"><input id="${inputId}" type="search" autocomplete="off" placeholder="${$t("搜索员工姓名或能力…")}" aria-controls="${
      inputId}-results" /><div class="employee-search-results" id="${inputId}-results" hidden></div><small class="field-hint" data-search-status role="status">${$t(
      "输入关键词搜索，每次最多显示 20 位。")}</small></div><div class="selected-employees" data-selected-employees></div>`);
    const input = host.querySelector("input"), results = host.querySelector(".employee-search-results"), picked = host.querySelector("[data-selected-employees]");
    const renderSelected = () => {
      const items = agents.filter(agent => selected.has(agent.id));
      setHtml(picked, html`<div class="employee-selection-count">${multiple ? $t("已选 {0} 位员工", [items.length]) : $t("当前项目经理")}</div>${items.length ? items.map(agent =>
        html`<div class="selected-employee"><input type="hidden" name="${name}" value="${agent.id}" /><span class="check-avatar ${roleColor(agent)}">${initialsOf(
          agent)}</span><div class="employee-picker-copy"><strong>${agent.name}${agent.status === "active" ? "" : $t("（已停用）")}</strong><small>${agent.description || $t("未填写简介")}</small></div><button
          type="button" class="text-action" data-remove-employee="${agent.id}" aria-label="${$t("移除{0}",
          [agent.name])}">${$t("移除")}</button></div>`) : html`<p class="field-hint">${$t("尚未选择员工，请在上方搜索添加。")}</p>`}`);
    };
    const search = () => {
      const matches = employeeSearchResults(agents, input.value, selected);
      results.hidden = !input.value.trim();
      setHtml(results, html`${matches.length ? matches.map(agent => html`<button type="button" data-pick-employee="${agent.id}"><span class="check-avatar ${roleColor(agent)}">${initialsOf(
        agent)}</span><span class="employee-picker-copy"><strong>${agent.name}</strong><small>${agent.description || $t("未填写简介")}</small></span><span>${multiple ? $t("添加") : $t(
          "选择")}</span></button>`) : html`<p class="field-hint">${$t("未找到可添加的员工，试试其他关键词。")}</p>`}`);
      host.querySelector("[data-search-status]").textContent = input.value.trim() ? $t("显示 {0} 位候选员工，最多 20 位；可继续输入缩小范围。", [matches.length]) : $t("输入关键词搜索，每次最多显示 20 位。");
    };
    input.addEventListener("input", search);
    input.addEventListener("keydown", event => {
      if (event.key === "ArrowDown") { event.preventDefault(); results.querySelector("button")?.focus(); }
      if (event.key === "Enter") event.preventDefault();
      if (event.key === "Escape") { event.stopPropagation(); input.value = ""; search(); }
    });
    results.addEventListener("keydown", event => {
      const buttons = [...results.querySelectorAll("button")], index = buttons.indexOf(document.activeElement);
      if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
      if (event.key === "Escape") { event.stopPropagation(); input.focus(); input.value = ""; search(); }
    });
    host.addEventListener("click", event => {
      const add = event.target.closest("[data-pick-employee]"), remove = event.target.closest("[data-remove-employee]");
      if (add) { if (!multiple) selected.clear(); selected.add(add.dataset.pickEmployee); input.value = ""; }
      else if (remove) selected.delete(remove.dataset.removeEmployee);
      else return;
      renderSelected(); search(); input.focus(); clearInvalidField(input);
    });
    renderSelected();
  }

  /** Update the active task's selected members. */
  async function editTaskMembers() {
    await loadCatalogReferences();
    const workspace=state.workspace,run=workspace.run;
    const members=workspaceAgents(workspace,state.agents);
    const locked=new Set([run.manager.id,...workspace.traces.filter(t=>t.status==='running').map(t=>t.agentId),...(workspace.dispatches || []).filter(d=>!['done','cancelled'].includes(d.status)).map(
      d=>d.recipientAgentId)]);
    openModal(html`<h2>${$t("任务成员")}</h2><form id="task-members-form"><div id="run-member-picker"></div><p class="field-hint">${$t("保留当前经理；正在执行、等待处理或回复的成员暂不能移除。")}</p><p role="alert"
      data-member-error></p><div class="form-actions"><button class="ghost-button" type="button" data-close-modal>${$t("取消")}</button><button class="primary-button" type="submit">${$t(
      "保存")}</button></div></form>`);
    const catalog=[...members,...state.agents.filter(a=>a.status==='active'&&a.id!==run.manager.sourceAgentId&&!members.some(m=>m.id===a.id))];
    const selection=createEmployeeMultiSelect($('#run-member-picker'),{id:'run-members',label:$t("数字员工"),placeholder:$t("添加员工"),items:catalog,selectedIds:members.map(a=>a.id),
      lockedIds:[...locked],lockReason:id=>id===run.manager.id?$t("必须保留当前项目经理"):$t("此员工有尚未结束的执行或交接"),detail:agent=>html`<small>${agent.description || ''}</small>`});
    $('#task-members-form').onsubmit=async event=>{
      event.preventDefault();const button=event.currentTarget.querySelector('[type=submit]');button.disabled=true;
      try{await api(`/api/runs/${run.id}/members`,{method:'PUT',body:JSON.stringify({memberAgentIds:selection.value()})});closeModal();await loadWorkspace(run.id);toast($t("任务成员已更新。"));}
      catch(error){$('[data-member-error]').textContent=error.message;button.disabled=false;}
    };
  }

  /** Edit team properties and membership in the shared dialog. */
  async function teamModal(existing = null) {
    await loadCatalogReferences();
    openModal(html`
    <h2>${existing ? $t("编辑团队") : $t("创建团队")}</h2>
    <form id="team-form" novalidate>
      <div class="form-field"><label for="team-name">${$t("团队名称")} <b>*</b></label><input id="team-name" name="name" value="${existing?.name || ""}" placeholder="${$t(
        "例如：产品交付组")}" /><div class="field-error"></div></div>
      <div class="form-field"><label for="team-mission">${$t("团队使命")}</label><textarea id="team-mission" name="mission" rows="2">${existing?.mission || ""}</textarea></div>
      <div class="form-field"><div id="team-members-picker"></div><div class="field-error"></div></div>
      <label class="directory-enabled-control team-enabled-control"><input type="checkbox" data-enabled-toggle ${!existing || existing.status==='active'?'checked':''}><span><strong>${$t(
        "启用此团队")}</strong><small>${$t("停用后不在新任务的团队列表中显示")}</small></span></label><input type="hidden" name="status" value="${existing?.status==='inactive'?'inactive':'active'}">
      <div class="form-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button><button type="submit" class="primary-button">${existing ? $t("保存修改") : $t(
        "创建团队")}</button></div>
    </form>`);
    const form = $("#team-form"); form.closest('.modal').classList.add('team-config-modal');
    form.querySelector('[data-enabled-toggle]').onchange=event=>{form.elements.status.value=event.target.checked?'active':'inactive';};
    const selection = createEmployeeMultiSelect($('#team-members-picker'), { id:'team-members', label:$t("团队员工"), placeholder:$t("搜索并添加员工"), items:state.agents,
      selectedIds:existing?.memberAgentIds || [], detail: agent => html`<small>${agent.description || $t("数字员工@@item")}</small>` });
    form.addEventListener('submit', async event => {
      event.preventDefault(); clearInvalid(form);
      if (!form.name.value.trim()) { setInvalid(form.name, $t("请填写团队名称。")); return; }
      try {
        await api(existing ? `/api/teams/${existing.id}` : '/api/teams', { method:existing ? 'PUT' : 'POST', body:JSON.stringify({name:form.name.value,mission:form.mission.value,
          memberAgentIds:selection.value(),status:form.elements.status.value}) });
        closeModal(); toast($t("团队已保存。")); await refresh();
      } catch(error) { toast(error.message,true); }
    });
  }

  const newTeamModal = () => teamModal();

  return { renderTeams, renderWorkflows, workflowDetails, renderAgents, renderRoles, roleModal, newRoleModal, workflowModal, agentModal, newAgentModal, configurationDeletionModal, editTaskMembers,
    teamModal, newTeamModal };
}
