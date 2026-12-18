// Project selection scopes the existing directory. Only an explicit task click opens a Run.
import { $t } from "/client/i18n.mjs";
import { html, setHtml } from "../html.mjs";
import { state } from "./state.mjs";
import { api } from "./api.mjs";
import { $, toast } from "./components.mjs";
import { openModal, closeModal } from "./dialogs.mjs";

const folder = color => html`<svg class="project-folder" data-color="${color}" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M3 7V5a1 1 0 0 1 1-1h6l2.5 3H20a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 2h18"/></svg>`;
const data = () => state.projectDirectory || {projects:[], unassigned:0};
const current = () => data().projects.find(p => p.id === state.taskProject);
export const readProjects = () => api("/api/projects");
export function projectLabel(id) {
  if (!id) return $t("全部任务");
  if (id === "none") return $t("未加入项目");
  return data().projects.find(p => p.id === id)?.name || $t("项目");
}
export function projectOptions(projects, selected) {
  return html`<option value="">${$t("未加入项目")}</option>${projects.filter(p=>!p.archivedAt || p.id===selected)
    .map(p=>html`<option value="${p.id}">${p.name}${p.archivedAt ? " · "+$t("已归档") : ""}</option>`)}`;
}

function projectRow(p) {
  const selected = (state.taskProject || "") === p.id;
  return html`<div class="project-row" data-current="${selected}">
    <button data-project-id="${p.id}" aria-pressed="${selected}" title="${p.name}">${p.id ? folder(p.color) : ""}
      <span>${p.name}</span><small>${p.count}</small></button>
    ${p.color ? html`<button data-edit-project="${p.id}" class="project-more" aria-label="${$t("管理项目")} · ${p.name}" title="${$t("管理项目")}">···</button>` : ""}
  </div>`;
}

export function renderProjects() {
  const panel = $("#project-browser");
  if (!panel) return;
  panel.hidden = state.currentView !== "tasks" || state.taskArchiveView;
  if (panel.hidden) return;
  $("#breadcrumb-current").textContent = projectLabel(state.taskProject);
  if (!$("#project-search")) {
    setHtml(panel, html`<div class="project-head"><strong>${$t("任务中心")}</strong></div>
      <div class="project-search"><input type="search" id="project-search" placeholder="${$t("搜索项目")}" aria-label="${$t("搜索项目")}"/></div>
      <div id="project-tree"></div>`);
    $("#project-search").oninput = renderProjects;
  }
  const {projects, unassigned} = data();
  const filter = $("#project-search").value.trim().toLowerCase();
  const active = projects.filter(p => !p.archivedAt && p.name.toLowerCase().includes(filter));
  const archived = projects.filter(p => p.archivedAt && p.name.toLowerCase().includes(filter));
  const tree = $("#project-tree");
  const markup = html`${projectRow({id:"",name:projectLabel(""),count:projects.reduce((n,p)=>n+p.count,unassigned)})}
    ${projectRow({id:"none",name:projectLabel("none"),count:unassigned})}
    <div class="project-heading">${$t("项目列表")} <small>${active.length}</small>
      <button data-new-project class="header-icon-action create-icon" aria-label="${$t("新建项目")}" title="${$t("新建项目")}"></button></div>
    ${active.map(projectRow)}
    ${filter && !active.length && !archived.length ? html`<p class="project-empty" role="status">${$t("未找到项目")}</p>` : ""}
    ${archived.length ? html`<details><summary>${$t("已归档")} · ${archived.length}</summary>${archived.map(projectRow)}</details>` : ""}`;
  if (tree.lastMarkup === String(markup)) return;
  const expanded = tree.querySelector("details")?.open;
  setHtml(tree, markup);
  tree.lastMarkup = String(markup);
  if (tree.querySelector("details")) tree.querySelector("details").open = Boolean(expanded || current()?.archivedAt || filter);
}

function formDialog(title, fields, submit, save, secondary = "") {
  openModal(html`<h2>${title}</h2><form id="project-form">${fields}
    <div class="form-actions">${secondary}<button type="button" class="ghost-button" data-close-modal>${$t("取消")}</button>
    <button type="submit" class="primary-button">${submit}</button></div></form>`);
  const form = $("#project-form");
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = "1";
    try { await save(form, event.submitter?.value); }
    catch (error) { toast(error.message, true); }
    finally { delete form.dataset.saving; }
  };
  return form;
}

function editProject(project, refresh) {
  formDialog(project ? $t("管理项目") : $t("新建项目"), html`
    <div class="form-field"><label for="project-name">${$t("项目名称")}</label>
      <input id="project-name" name="name" maxlength="100" required value="${project?.name || ""}"></div>`,
    $t("保存"), async (form, action) => {
      const archive = action === "archive";
      const body = archive ? {archived:!project.archivedAt} : Object.fromEntries(new FormData(form));
      const result = await api(project ? "/api/projects/"+project.id : "/api/projects", {method:project?"PUT":"POST",body:JSON.stringify(body)});
      if (!form.isConnected) return;
      closeModal();
      if (!project && $("#project-search")) $("#project-search").value = "";
      await refresh(!project ? result.project.id : archive && result.project.archivedAt && current()?.id === project.id ? "" : undefined);
    }, project ? html`<button class="ghost-button" type="submit" formnovalidate value="archive">${project.archivedAt ? $t("恢复项目") : $t("归档项目")}</button>` : "");
}

async function move(taskIds, projectId, form, refresh) {
  if (!taskIds.length) throw new Error($t("请选择任务"));
  await api("/api/project-tasks", {method:"POST", body:JSON.stringify({taskIds, projectId})});
  if (!form.isConnected) return;
  closeModal();
  await refresh();
}

async function addExisting(refresh) {
  const project = current();
  if (!project || project.archivedAt) return;
  const form = formDialog($t("添加已有任务"), html`<p>${$t("移动到项目")} · ${project.name}</p>
    <input type="search" aria-label="${$t("搜索任务")}" placeholder="${$t("搜索任务")}">
    <div class="project-choices">${$t("加载中")}</div>`, $t("移动到项目"),
    form=>move(new FormData(form).getAll("task"),project.id,form,refresh));
  const host = form.querySelector(".project-choices");
  const search = form.querySelector("input");
  search.oninput = () => {
    for (const label of host.querySelectorAll("label")) label.hidden = !label.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
  };
  try {
    let page=1, total=1;
    const items=[];
    while (page <= total && form.isConnected) {
      const result=await api(`/api/tasks?archived=false&pageSize=100&page=${page++}`);
      items.push(...result.tasks.filter(task=>task.projectId !== project.id));
      total=result.totalPages;
    }
    setHtml(host,items.length ? html`${items.map(task=>html`<label><input name="task" type="checkbox" value="${task.id}">
      ${task.title}<small>${projectLabel(task.projectId || "none")}</small></label>`)}` : html`${$t("没有匹配的任务")}`);
    search.oninput();
  } catch(error) { host.textContent = error.message; }
}

export function bindProjects(refreshDirectory) {
  async function refresh(id) {
    if (state.currentView !== "tasks" || state.taskArchiveView) return;
    if (id !== undefined) {
      state.taskProject = id;
      state.listPages.tasks = 1;
      state.taskCandidates = [];
      if (state.directoryPages) delete state.directoryPages.tasks;
    }
    await refreshDirectory({paint:true});
  }
  document.addEventListener("click", event => {
    const target = event.target.closest("[data-project-id],[data-new-project],[data-edit-project],[data-move-task],[data-add-existing]");
    if (!target) return;
    if (target.hasAttribute("data-project-id")) {
      refresh(target.dataset.projectId).catch(error=>toast(error.message,true));
    } else if (target.hasAttribute("data-move-task")) {
      const task = state.tasks.find(t=>t.id===target.dataset.moveTask);
      if (!task) return;
      const form = formDialog($t("移动到项目"), html`<p>${task.title}</p><div class="form-field"><label for="move-target">${$t("所属项目")}</label>
        <select id="move-target">${projectOptions(data().projects,task.projectId)}</select></div>`,
        $t("确定"),form=>move([task.id],form.querySelector("select").value || null,form,refresh));
      form.querySelector("select").value = task.projectId || "";
    } else if (target.hasAttribute("data-add-existing")) {
      addExisting(refresh).catch(error=>toast(error.message,true));
    } else editProject(data().projects.find(p=>p.id===target.dataset.editProject),refresh);
  });
}
