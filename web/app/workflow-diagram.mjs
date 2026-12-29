import { html } from "../html.mjs";
import { $t } from "/client/i18n.mjs";
import { mountWorkflowGraph } from "../workflow-graphs.mjs";
import { loadVendor, $ } from "./components.mjs";

/** Render an independent viewport for a workflow graph. */
export function workflowDiagramCanvas(scope, key, title, className = "workflow-diagram-viewport") {
  const id = `${scope}:${key}`;
  return html`<section class="workflow-diagram" aria-label="${title}">
    <div class="workflow-diagram-head"><div><span>WORKFLOW MAP</span><strong>${title}</strong></div><div class="workflow-zoom-controls" role="group" aria-label="${$t("工作流缩放")}"><button type="button"
      class="small-button" disabled data-workflow-view="zoom-out" data-scope="${scope}" data-key="${key}" aria-label="${$t("缩小工作流")}">−</button><button type="button" class="small-button" disabled
      data-workflow-view="reset" data-scope="${scope}" data-key="${key}" data-workflow-scale="${id}" aria-label="${$t(
      "工作流恢复 100%")}">100%</button><button type="button" class="small-button" disabled data-workflow-view="zoom-in" data-scope="${scope}" data-key="${key}" aria-label="${$t(
        "放大工作流")}">＋</button><button type="button" class="small-button" disabled data-workflow-view="fit" data-scope="${scope}" data-key="${key}">${$t("适应画布")}</button><button type="button"
        class="small-button" disabled data-workflow-view="format" data-scope="${scope}" data-key="${key}">${$t("整理布局")}</button></div>
    </div>
    <div class="diagram-viewport ${className}" tabindex="0" aria-label="${$t("{0}；滚轮缩放，拖动平移；+/-缩放，0恢复100%。", [title])}">
      <div class="diagram-graph" data-workflow-diagram-graph="${id}"></div>
    </div>
    <div class="workflow-diagram-foot"><p class="workflow-diagram-note">${$t("箭头表示职责之间的预期交接；项目经理可依据 Trace 与产物重新选择任意职责。")}</p></div>
  </section>`;
}

/** Load graph vendors and mount the current workflow viewport. */
export async function mountWorkflowDiagram(scope, key, workflow, options = {}) {
  const id = `${scope}:${key}`;
  const container = $(`[data-workflow-diagram-graph="${id}"]`);
  if (!container || container.dataset.mounting) return;
  container.dataset.mounting = "true";
  try {
    await Promise.all([loadVendor("x6"), loadVendor("elk")]);
    if (!container.isConnected) return;
    mountWorkflowGraph(scope,key,container,workflow,options,scale=>{const label=$(`[data-workflow-scale="${CSS.escape(id)}"]`);if(label)label.textContent=Math.round(scale*100)+'%';
      container.dataset.scale=String(scale);});
  } catch (error) { if (container.isConnected) container.textContent = error.message; }
}
