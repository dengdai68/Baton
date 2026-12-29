import { html, setHtml } from "../html.mjs";
// Task and automation configuration forms and submission.
import { $t } from "/client/i18n.mjs";
import { createEmployeeMultiSelect } from "../marketplace.mjs";
import { projectOptions, readProjects } from "./projects.mjs";
import { attachmentControls, bindImagePaste, draftAttachments, imageAttachment, openAttachmentImage } from "../communication.js";
import { addTaskFiles, releaseTaskFile, taskAttachmentInputs, uploadTaskAttachments } from "./collaboration.mjs";
import { state, session } from "./state.mjs";
import { workflowDiagramCanvas,mountWorkflowDiagram } from "./workflow-diagram.mjs";
import { disposeWorkflowGraphs } from "../workflow-graphs.mjs";
import { $, toast } from "./components.mjs";
import { api } from "./api.mjs";
import { openModal, closeModal, clearInvalidField, setInvalid, clearInvalid } from "./dialogs.mjs";

function bindTaskInputs(form, task) {
  const items = (task?.attachments || []).map(file => ({
    id:file.id, uploaded:file, file,
    previewURL:imageAttachment(file.name) ? `/api/tasks/${encodeURIComponent(task.id)}/attachments/${encodeURIComponent(file.id)}?preview=1` : null
  }));
  const strip = form.querySelector('[data-input-files]');
  const render = () => setHtml(strip, html`${draftAttachments(items, 'task')}`);
  const add = files => {
    if (form.dataset.saving) return;
    addTaskFiles(items, files);
    render();
  };
  for (const [button, input] of [['data-task-attach','data-task-file'],['data-task-attach-image','data-task-image-file']]) {
    const picker = form.querySelector(`[${input}]`);
    form.querySelector(`[${button}]`).onclick = () => { if (!form.dataset.saving) picker.click(); };
    picker.onchange = () => { add(picker.files); picker.value = ''; };
  }
  bindImagePaste(form.elements.objective, add);
  strip.onclick = event => {
    const image = event.target.closest('[data-chat-image]');
    if (image) { event.stopPropagation(); openAttachmentImage(image); return; }
    const remove = event.target.closest('[data-remove-task-attachment]');
    if (!remove || form.dataset.saving) return;
    const index = items.findIndex(item => item.id === remove.dataset.removeTaskAttachment);
    if (index >= 0) releaseTaskFile(items.splice(index, 1)[0]);
    render();
  };
  render();
  return items;
}

/** Wire task and automation configuration forms and submission. */
export function createTaskForm({ loadCatalogReferences, refresh, setView, runTask, automationUI }) {
  /* ---------- 创建弹窗 ---------- */

  /** Load catalog choices and edit a task or automation draft. */
  async function newTaskModal({ automation = false, existing = null, teamId = null, draft = null } = {}) {
    openModal(html`<h2>${automation?$t("读取自动化配置"):$t("读取任务配置")}</h2><div data-task-catalog-loading class="directory-empty is-loading" role="status" aria-busy="true"><strong>${$t(
      "正在读取成员与工作流")}</strong>${$t("读取完成后可继续编辑。")}</div><div class="form-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button></div>`);
    const loading=$('[data-task-catalog-loading]');
    let catalog, directory;
    try {[catalog,directory]=await Promise.all([loadCatalogReferences(),automation ? null : readProjects()]);}
    catch(error){if(loading.isConnected){loading.classList.remove('is-loading');loading.setAttribute('role','alert');loading.setAttribute('aria-busy','false');
      setHtml(loading, html`<strong>${$t("配置读取失败")}</strong>${error.message}<button type="button" class="small-button" data-retry-task-catalog>${$t("重试")}</button>`);
      loading.querySelector('[data-retry-task-catalog]').onclick=()=>newTaskModal({automation,existing,teamId,draft});}return;}
    if(!loading.isConnected)return;
    const source = existing || draft;
    if (!catalog.agents.some(agent => agent.status === "active")) { closeModal();toast($t("请先创建或启用数字员工。"), true); return; }
    openModal(html`
    <h2>${automation ? existing ? $t("编辑自动化") : $t("新建自动化") : existing ? $t("编辑任务草稿") : $t("新建任务")}</h2>
    <form id="task-form" novalidate>
      <div class="form-field task-title-field"><label for="task-title">${automation ? $t("自动化名称") : $t("任务标题")} <b>*</b></label>
        <input id="task-title" name="title" placeholder="${$t("例如：订单结算页重构")}" /><div class="field-error"></div></div>
      <div class="form-field task-description-field"><label for="task-objective">${$t("内容描述")} <b>*</b></label>
        <div class="${automation ? '' : 'message-composer-input task-input-composer'}">
        ${automation ? '' : html`<div class="communication-draft-attachments" data-input-files></div>`}
        <textarea id="task-objective" name="objective" rows="6" placeholder="${$t("描述要完成的事、背景和要求…")}"></textarea>
        ${automation ? '' : html`<div class="communication-composer-actions">${attachmentControls("task")}</div>${taskAttachmentInputs}`}
        </div><div class="field-error"></div></div>
      ${automation ? html`<section class="automation-schedule-fields" aria-labelledby="automation-schedule-title"><h3 id="automation-schedule-title">${$t("执行计划")}</h3><div class="form-field"><label
        for="automation-cron">${$t("Cron · 分 时 日 月 周")} <b>*</b></label><input id="automation-cron" name="cron" value="${source?.cron || '0 9 * * 1-5'}" placeholder="0 9 * * 1-5"><div
        class="field-error"></div></div></section>` : ''}
        <div class="form-grid task-selectors">
          <div class="form-field${automation ? '' : ' full'}"><div id="task-members-picker"></div><div class="field-error"></div></div>
          ${automation ? '' : html`<div class="form-field"><label for="task-project">${$t("所属项目")}</label>
            <select id="task-project" name="projectId">${projectOptions(directory.projects,existing?.projectId)}</select></div>`}
          <div class="form-field"><label for="task-workflow">${$t("流程模板")}</label>
            <select id="task-workflow" name="workflowTemplateId"><option value="">${$t("默认协作")}</option>${source?.workflowTemplateId && !catalog.workflowTemplates.some(template=>template.id===
              source.workflowTemplateId) ? html`<option value="${source.workflowTemplateId}">${$t(
        "{0}（已删除，请重新选择）", [source.workflowSnapshot?.name || $t("原流程模板")])}</option>` : ''}${catalog.workflowTemplates.map((template) => html`<option value="${template.id}">${
          template.name}</option>`)}</select></div><div class="form-field full" id="task-flow-preview" hidden></div>
        </div>
        ${automation ? '' : html`<small class="task-workspace-hint">${$t("系统工作根目录 {0}/tasks/任务ID/RunID", [state.settings?.workspaceRoot || "/tmp/Baton"])}</small>`}
      <div class="form-actions task-form-footer">${automation ? html`<span class="automation-create-note">${existing ? existing.enabled ? $t("已启用") : $t("已停用") : $t("创建后默认启用")}</span>` : ''}
        <div class="task-submit-actions"><button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>${automation && !existing ? html`<button type="submit" class="ghost-button"
          value="disabled">${$t("保存为停用")}</button>` : !automation
        ? html`<button type="submit" class="secondary-button" value="draft">${existing ? $t("保存修改") : $t("保存草稿")}</button>` : ''}<button type="submit" class="primary-button" value="start">${
          automation ? existing ? $t("保存修改") : $t("创建并启用") : $t("保存并开始")}</button></div>
      </div>
    </form>`);
    $("#modal-content").closest(".modal").classList.add("task-create-modal");
    if(automation) $("#modal-content").closest(".modal").classList.add("automation-create-modal");
    const form = $("#task-form");
    const files = automation ? [] : bindTaskInputs(form, existing);
    const candidates = catalog.agents.filter(agent => agent.status === "active");
    if (!automation) {
      const select = $('#task-project');
      const suggested = source ? source.projectId : state.currentView === 'tasks' ? state.taskProject : null;
      select.value = directory.projects.some(p => p.id === suggested && (!p.archivedAt || existing)) ? suggested : '';
    }
    const savedMembers = [...(source?.memberSnapshots || []),source?.managerSnapshot].filter(Boolean);
    const unavailable = (source?.memberAgentIds || []).filter(id=>!candidates.some(agent=>agent.id===id)).map(id=>({...catalog.agents.find(agent=>agent.id===id) || savedMembers.find(agent=>
      agent.id===id) || {id,name:$t("已删除员工 {0}", [id.slice(0,8)])},status:'inactive'}));
    const teams = catalog.teams.filter(team => team.status === "active").map(team => ({ ...team, description: $t("{0} 位员工 · 团队", [team.memberAgentIds.length]), selectionKind: "team" }));
    const expandMembers = item => item.selectionKind === 'team' ? item.memberAgentIds.filter(value => candidates.some(agent => agent.id === value)) : [item.id];
    const presetTeam = teamId ? teams.find(team => team.id === teamId) : null;
    let selectedMembers = source?.memberAgentIds || (presetTeam ? expandMembers(presetTeam) : []);
    const memberSelection = createEmployeeMultiSelect($('#task-members-picker'), { selectedIds:selectedMembers, managerId:source?.managerAgentId || null, onManagerChange:()=>clearInvalidField($(
      '#task-members')), id: 'task-members', namesOnly:true, label:$t("任务成员"), placeholder:$t("添加团队或数字员工"), items:[...teams,...candidates,...unavailable], available:item=>item.selectionKind==='team'
      ||item.status==='active', hideUnavailable:true, unavailableLabel:$t("不可用"), detail:item=>html`<small>${item.description || $t("数字员工@@item")}</small>`, expand:expandMembers, onChange:values=>{
      selectedMembers=values;clearInvalidField($('#task-members'));} });
    if (source) { form.elements.title.value=source.title; form.elements.objective.value=source.objective;
      form.elements.workflowTemplateId.value=source.workflowTemplateId || ""; }
    const preview=form.querySelector('#task-flow-preview'),selector=form.elements.workflowTemplateId;
    let version=0;
    async function previewWorkflow(){
      const id=selector.value,request=++version;
      disposeWorkflowGraphs('picker');
      preview.hidden=!id;preview.replaceChildren();
      if(!id)return;
      preview.textContent=$t("加载中…");
      try{
        const {workflowTemplate}=await api('/api/workflow-templates/'+encodeURIComponent(id));
        if(request!==version||!form.isConnected)return;
        setHtml(preview,workflowDiagramCanvas('picker',id,workflowTemplate.name,'workflow-template-viewport'));
        await mountWorkflowDiagram('picker',id,workflowTemplate);
      }catch(error){if(request===version)preview.textContent=error.message;}
    }
    selector.addEventListener('change',previewWorkflow);
    session.modalCancel = () => { version++; disposeWorkflowGraphs('picker'); files.forEach(releaseTaskFile); };
    void previewWorkflow();
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.dataset.saving) return;
      clearInvalid(form);
      let valid = true;
      if (!form.title.value.trim()) { setInvalid(form.title, $t("请填写任务标题。")); valid = false; }
      if (!form.objective.value.trim()) { setInvalid(form.objective, $t("请描述任务目标、范围或关键约束。")); valid = false; }

      const memberAgentIds = memberSelection.value();
      if (!memberAgentIds.length) { setInvalid($('#task-members'), $t("请至少选择一位员工。")); valid = false; }
      else if (memberAgentIds.some(id=>!candidates.some(agent=>agent.id===id))) { setInvalid($('#task-members'), $t("已选成员不可用，请移除后重新选择。")); valid = false; }
      else if (!memberSelection.managerId()) { setInvalid($('#task-members'), $t("点击已选员工，指定一位本次经理。")); valid = false; }
      if (!valid) return;
      form.dataset.saving="true"; form.querySelectorAll('[type="submit"]').forEach(button=>button.disabled=true);
      try {
        const data = new FormData(form);
        const input = Object.fromEntries(data);
        input.memberAgentIds = memberAgentIds;
        input.managerAgentId = memberSelection.managerId();
        if (automation) {
          input.enabled=existing ? existing.enabled : event.submitter?.value !== 'disabled';
          await api(existing ? `/api/automations/${existing.id}` : '/api/automations',{method:existing?'PUT':'POST',body:JSON.stringify(input)});
          closeModal(); toast(existing?$t("自动化已保存。"):$t("自动化已创建。")); await automationUI.refresh(); return;
        }
        if (!existing && draft?.sourceChat) input.sourceChat = draft.sourceChat;
        input.projectId ||= null;
        if (files.length || existing?.attachments?.length) input.attachmentIds = await uploadTaskAttachments(null, files);
        const created = await api(existing ? `/api/tasks/${existing.id}` : '/api/tasks', { method: existing ? 'PUT' : 'POST', body: JSON.stringify(input) });
        if (state.taskProject) {
          state.taskProject = created.task.projectId || "none";
          if (state.directoryPages) delete state.directoryPages.tasks;
          state.taskCandidates = [];
        }
        closeModal();
        if (event.submitter?.value !== "start") {
          // Saving a Task does not create a Run; keep the saved draft visible
          // even when the list previously had a search or status filter.
          state.tasks = [created.task, ...state.tasks.filter(task => task.id !== created.task.id)];
          state.taskChip = "all";
          state.taskSearch = { name: "", status: "all", workflow: "all" };
          state.listPages.tasks = 1;
          $("#task-search-form")?.remove();
          setView("tasks", { taskArchiveView: false });
          toast(existing ? $t("草稿修改已保存。") : $t("草稿已保存，点击启动开始执行。"));
          await refresh({ quiet: true });
          return;
        }
        await runTask(created.task.id, { taskCreated: !existing, taskUpdated: Boolean(existing) });
      } catch (error) { toast(error.message, true); } finally { delete form.dataset.saving; form.querySelectorAll('[type="submit"]').forEach(button=>button.disabled=false); }
    });
  }

  return { newTaskModal };
}
