// Reference manual chapters, SVG diagrams and workflow graph controls.
import { $t } from "/client/i18n.mjs";
import { disposeManualGraphs, mountManualGraph, mountWorkflowGraph } from "../manual-graphs.mjs";
import { state } from "./state.mjs";
import { loadVendor, $, $$, esc } from "./components.mjs";

/* ---------- 开发手册：当前实现的可检查系统图 ---------- */
const manualPages = {
  "data-model": {
    label: $t("数据模型 ER 图"),
    title: $t("数据模型与文件边界"),
    intro: $t("关系以当前 Store 的 node-less Run 模型为准。SQLite 只保存状态与索引；Trace、结果与 Artifact 内容始终是 Run 文件。"),
  },
  "system-architecture": {
    label: $t("系统架构图"),
    title: $t("系统模块、调用方向与边界"),
    intro: $t("这是当前单机 Node.js 实现，而不是未来生产拓扑。实线表示同步调用或数据流，虚线表示事件推送；模型 Provider 永远不能直接写领域状态。"),
  },
  "task-flow": {
    label: $t("任务流转图"),
    title: $t("任务如何被项目经理驱动"),
    intro: $t("工作流定义职责与交接参考；项目经理每轮依据 Trace、产物、消息、决策和缺陷选择下一次协作，任何角色都可被重新选择。"),
  },
};

/** Render the manual chapter's diagram host and zoom controls. */
function diagramCanvas(key, title) {
  return `<section class="diagram-panel panel">
    <div class="diagram-panel-head">
      <div><div class="panel-kicker">INTERACTIVE DIAGRAM</div><h3>${esc(title)}</h3></div>
      <div class="diagram-controls" aria-label="${$t("图表缩放控制")}">
        <button class="diagram-control" type="button" data-diagram-action="zoom-out" data-diagram-key="${key}" aria-label="${$t("缩小")}">−</button>
        <span class="diagram-scale" data-diagram-scale="${key}">—</span>
        <button class="diagram-control" type="button" data-diagram-action="zoom-in" data-diagram-key="${key}" aria-label="${$t("放大")}">＋</button>
        <button class="diagram-fit" type="button" data-diagram-action="fit" data-diagram-key="${key}">${$t("适应画布")}</button>
      </div>
    </div>
    <div class="diagram-viewport" tabindex="0" aria-label="${$t("{0}；滚轮缩放，左键拖动画布，按加号或减号缩放，按零适应画布，并可使用下方小地图定位", [esc(title)])}">
      <div class="diagram-graph" data-diagram-graph="${key}"></div>
    </div>
    <div class="diagram-panel-foot"><p class="diagram-gesture">${$t("滚轮缩放 · 左键拖动画布 · ＋/− 缩放 · 0 适应画布 · 小地图定位")}</p>
      <div class="diagram-minimap" data-diagram-minimap="${key}" aria-label="${$t("关系图小地图")}"></div>
    </div>
  </section>`;
}

/** Render an independent viewport for a workflow graph. */
function workflowDiagramCanvas(scope, key, title, className = "workflow-diagram-viewport") {
  const id = `${scope}:${key}`;
  return `<section class="workflow-diagram" aria-label="${esc(title)}">
    <div class="workflow-diagram-head"><div><span>WORKFLOW MAP</span><strong>${esc(title)}</strong></div>` +
    `<div class="workflow-zoom-controls" role="group" aria-label="${$t("工作流缩放")}">` +
    `<button type="button" class="small-button" disabled data-workflow-view="zoom-out" data-scope="${esc(scope)}" data-key="${esc(key)}" aria-label="${$t("缩小工作流")}">−` +
    `</button><button type="button" class="small-button" disabled data-workflow-view="reset" data-scope="${esc(scope)}" data-key="${esc(key)}" data-workflow-scale="${esc(id)}" aria-label="${$t(
      "工作流恢复 100%")}">100%` +
    `</button><button type="button" class="small-button" disabled data-workflow-view="zoom-in" data-scope="${esc(scope)}" data-key="${esc(key)}" aria-label="${$t("放大工作流")}">＋` +
    `</button><button type="button" class="small-button" disabled data-workflow-view="fit" data-scope="${esc(scope)}" data-key="${esc(key)}">${$t("适应画布")}` +
    `</button><button type="button" class="small-button" disabled data-workflow-view="format" data-scope="${esc(scope)}" data-key="${esc(key)}">${$t("整理布局")}` +
    `</button></div>
    </div>
    <div class="diagram-viewport ${esc(className)}" tabindex="0" aria-label="${$t("{0}；滚轮缩放，拖动平移；+/-缩放，0恢复100%。", [esc(title)])}">
      <div class="diagram-graph" data-workflow-diagram-graph="${esc(id)}"></div>
    </div>
    <div class="workflow-diagram-foot"><p class="workflow-diagram-note">${$t("箭头表示职责之间的预期交接；项目经理可依据 Trace 与产物重新选择任意职责。")}</p></div>
  </section>`;
}

/** Load graph vendors and mount the current workflow viewport. */
async function mountWorkflowDiagram(scope, key, workflow, options = {}) {
  const id = `${scope}:${key}`;
  const container = $(`[data-workflow-diagram-graph="${id}"]`);
  if (!container || container.dataset.mounting) return;
  container.dataset.mounting = "true";
  try {
    await Promise.all([loadVendor("x6"), loadVendor("elk")]);
    if (!container.isConnected) return;
    mountWorkflowGraph(scope,key,container,null,workflow,options,scale=>{const label=$(`[data-workflow-scale="${CSS.escape(id)}"]`);if(label)label.textContent=Math.round(scale*100)+'%';
      container.dataset.scale=String(scale);});
  } catch (error) { if (container.isConnected) container.textContent = error.message; }
}

/** Wrap a static reference diagram with its accessible title and view box. */
function svgFrame(label, body, viewBox = "0 0 1600 980") {
  return `<svg class="architecture-svg" viewBox="${viewBox}" role="img" aria-label="${esc(label)}" xmlns="http://www.w3.org/2000/svg">
    <defs><marker id="diagram-arrow" markerWidth="10" markerHeight="10" refX="8" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L9,4 L0,8 z" /></marker></defs>${body}
  </svg>`;
}

/** Draw the data model reference diagram. */
function dataModelSvg() {
  return svgFrame($t("Baton 当前数据模型 ER 图"), `
    <text class="svg-caption" x="50" y="48">${$t("领域 metadata（SQLite 快照）")}</text>
    <rect class="diagram-boundary" x="36" y="64" width="1518" height="765" rx="24" />
    <g class="diagram-edge"><path d="M422 211 L304 211" marker-end="url(#diagram-arrow)" /><text x="334" y="197">memberAgentIds[]</text>
      <path d="M700 211 L970 211" marker-end="url(#diagram-arrow)" /><text x="785" y="197">workflowSnapshot</text>
      <path d="M1175 120 L1175 88 L188 88 L188 120" marker-end="url(#diagram-arrow)" /><text x="440" y="80">${$t("memberSnapshots · managerSnapshot（不保存团队关联）")}</text>
      <path d="M1175 315 L1175 411" marker-end="url(#diagram-arrow)" /><text x="1190" y="368">taskId · 1:N</text>
      <path d="M1175 315 L1222 648" marker-end="url(#diagram-arrow)" /><text x="1200" y="500">nodeAssignments</text>
      <path d="M1072 532 L250 650" marker-end="url(#diagram-arrow)" /><text x="590" y="574">1:N · node / manager / consultation / reflection` +
    `</text>
      <path d="M1090 568 L500 650" marker-end="url(#diagram-arrow)" /><text x="762" y="633">1:N · conversationId</text>
      <path d="M1175 594 L808 650" marker-end="url(#diagram-arrow)" /><text x="958" y="634">1:N · traceId</text>
      <path d="M1295 594 L1360 650" marker-end="url(#diagram-arrow)" /><text x="1323" y="633">1:N</text>
      <path d="M330 745 L1250 745" marker-end="url(#diagram-arrow)" /><text x="752" y="732">Trace.outputArtifactIds[] · Artifact.traceId</text>
      <path d="M1370 806 L1370 882" marker-end="url(#diagram-arrow)" /><text x="1382" y="856">storagePath</text></g>
    <g class="diagram-node agent"><rect x="72" y="120" width="232" height="180" rx="16" /><text class="node-title" x="92" y="153">Agent` +
    `</text><text class="node-field" x="92" y="182">id · name · status · kind</text><text class="node-field" x="92" y="205">runtime · roleIds[]` +
    `</text><text class="node-field" x="92" y="228">skills / plugins / MCP paths</text>` +
    `<text class="node-note" x="92" y="270">${$t("提示词与能力定义员工工作方式")}</text></g>
    <g class="diagram-node"><rect x="422" y="120" width="278" height="205" rx="16" /><text class="node-title" x="442" y="153">Team</text>` +
    `<text class="node-field" x="442" y="182">id · name · mission · status</text><text class="node-field" x="442" y="205">memberAgentIds[]</text>` +
    `<text class="node-note" x="442" y="258">${$t("数字员工集合；可无项目经理")}</text><text class="node-note" x="442" y="280">${$t("仅在选人时展开员工")}</text></g>
    <g class="diagram-node workflow"><rect x="700" y="120" width="270" height="205" rx="16" />` +
    `<text class="node-title" x="720" y="153">WorkflowTemplate</text><text class="node-field" x="720" y="182">id · name · system · nodes[]</text>` +
    `<text class="node-field" x="720" y="205">dependsOn / handoffFrom</text>` +
    `<text class="node-field" x="720" y="228">deliverable · artifactPaths[]` +
    `</text><text class="node-note" x="720" y="270">repositoryPath: repos/&lt;repo&gt;</text></g>
    <g class="diagram-node task"><rect x="970" y="120" width="410" height="195" rx="16" /><text class="node-title" x="990" y="153">Task` +
    `</text><text class="node-field" x="990" y="182">id · objective · workspacePath · status</text>` +
    `<text class="node-field" x="990" y="205">memberAgentIds[] · workflowTemplateId</text>` +
    `<text class="node-field" x="990" y="228">workflowSnapshot · nodeAssignments{}</text>` +
    `<text class="node-note" x="990" y="270">${$t("冻结成员与工作流定义")}</text></g>
    <g class="diagram-node run"><rect x="970" y="411" width="410" height="183" rx="16" /><text class="node-title" x="990" y="444">Run</text>` +
    `<text class="node-field" x="990" y="473">id · taskId · status · nodeStates{}</text>` +
    `<text class="node-field" x="990" y="496">manager · reflectionAgent</text>` +
    `<text class="node-field" x="990" y="519">waitingNode / waitingAgent / conversation</text>` +
    `<text class="node-note" x="990" y="557">${$t("一次真实交付的状态权威")}</text></g>
    <g class="diagram-node trace"><rect x="72" y="650" width="258" height="155" rx="16" /><text class="node-title" x="92" y="683">Trace` +
    `</text><text class="node-field" x="92" y="712">runId · workflowNodeId · agentId</text>` +
    `<text class="node-field" x="92" y="735">type · status · tracePath` +
    `</text><text class="node-note" x="92" y="770">${$t("每次 Claude Code 调用一条")}` +
    `</text></g>
    <g class="diagram-node message"><rect x="390" y="650" width="254" height="155" rx="16" />` +
    `<text class="node-title" x="410" y="683">Message` +
    `</text><text class="node-field" x="410" y="712">runId · conversationId · nodeId</text>` +
    `<text class="node-field" x="410" y="735">sender · recipient · kind</text><text class="node-note" x="410" y="770">${$t("协作内容；不同于 Event")}` +
    `</text></g>
    <g class="diagram-node decision"><rect x="704" y="650" width="208" height="155" rx="16" />` +
    `<text class="node-title" x="724" y="683">Decision` +
    `</text><text class="node-field" x="724" y="712">runId · traceId</text>` +
    `<text class="node-field" x="724" y="735">impact · affectedNodeIds[]</text>` +
    `<text class="node-note" x="724" y="770">${$t("已确认的关键决策")}</text></g>
    <g class="diagram-node artifact"><rect x="1240" y="650" width="260" height="155" rx="16" />` +
    `<text class="node-title" x="1260" y="683">Artifact` +
    `</text><text class="node-field" x="1260" y="712">runId · traceId · ownerAgentId</text>` +
    `<text class="node-field" x="1260" y="735">hash · bytes · version</text><text class="node-note" x="1260" y="770">${$t("metadata，不保存文件内容")}` +
    `</text></g>
    <text class="svg-caption" x="1070" y="872">${$t("Run 文件目录（真实文件，不入 SQLite）")}</text>
    <g class="diagram-node storage"><rect x="1110" y="882" width="390" height="74" rx="16" />` +
    `<text class="node-title" x="1130" y="912">runs/&lt;runId&gt;/traces/&lt;traceId&gt;/</text>` +
    `<text class="node-field" x="1130" y="936">events.ndjson · agent-result.json · output/ · workspace/</text></g>
  `);
}

/** Draw the architecture reference diagram. */
function systemArchitectureSvg() {
  return svgFrame($t("Baton 当前系统架构图"), `
    <rect class="diagram-boundary soft" x="46" y="72" width="400" height="800" rx="25" /><text class="svg-caption" x="72" y="110">${$t("本机浏览器边界")}</text>
    <rect class="diagram-boundary" x="490" y="72" width="698" height="800" rx="25" /><text class="svg-caption" x="516" y="110">${$t("Baton Node.js 进程边界")}</text>
    <rect class="diagram-boundary storage-boundary" x="1230" y="72" width="324" height="800" rx="25" />` +
    `<text class="svg-caption" x="1254" y="110">${$t("本机持久化边界")}</text>
    <g class="diagram-edge"><path d="M400 250 L555 250" marker-end="url(#diagram-arrow)" /><text x="438" y="235">HTTP /api</text>` +
    `<path class="dashed" d="M555 292 L400 292" marker-end="url(#diagram-arrow)" /><text x="438" y="315">SSE run-event</text>
      <path d="M765 326 L765 410" marker-end="url(#diagram-arrow)" /><text x="780" y="370">${$t("命令 / 只读聚合")}</text>` +
    `<path d="M946 326 L946 410" marker-end="url(#diagram-arrow)" /><text x="960" y="370">${$t("启动 / 恢复 Run")}</text>
      <path d="M830 550 L830 634" marker-end="url(#diagram-arrow)" /><text x="845" y="596">Provider invocation</text>` +
    `<path class="dashed" d="M870 634 L870 550" marker-end="url(#diagram-arrow)" /><text x="884" y="596">${$t("规范化流式事件")}</text>
      <path d="M1060 498 L1275 498" marker-end="url(#diagram-arrow)" /><text x="1110" y="484">SQLite metadata</text>` +
    `<path d="M1060 715 L1275 715" marker-end="url(#diagram-arrow)" /><text x="1110" y="700">${$t("trace / artifact 文件")}</text>
      <path d="M830 744 L830 796" marker-end="url(#diagram-arrow)" /><text x="845" y="782">Claude Code CLI</text></g>
    <g class="diagram-node ui"><rect x="92" y="180" width="308" height="154" rx="18" /><text class="node-title" x="116" y="216">web/ Console` +
    `</text><text class="node-field" x="116" y="246">${$t("路由、渲染、用户命令")}</text>` +
    `<text class="node-field" x="116" y="269">${$t("任务空间 / SSE / 文件预览")}</text>` +
    `<text class="node-note" x="116" y="302">${$t("不拥有领域状态，不直接调用 Provider")}</text></g>
    <g class="diagram-node http"><rect x="555" y="180" width="430" height="146" rx="18" />` +
    `<text class="node-title" x="579" y="216">server/index.mjs · HTTP transport</text>` +
    `<text class="node-field" x="579" y="246">${$t("API 路由、静态文件、SSE、错误边界")}</text>` +
    `<text class="node-note" x="579" y="280">${$t("只转换协议；不放编排策略或提示词")}</text></g>
    <g class="diagram-node store"><rect x="555" y="410" width="350" height="140" rx="18" />` +
    `<text class="node-title" x="579" y="446">server/store.mjs · Domain Store</text>` +
    `<text class="node-field" x="579" y="476">${$t("状态机、ID、校验、Event、metadata")}</text>` +
    `<text class="node-note" x="579" y="510">${$t("唯一可变更 Task / Run / Trace 状态的模块")}</text></g>
    <g class="diagram-node orchestration"><rect x="945" y="410" width="198" height="140" rx="18" />` +
    `<text class="node-title" x="968" y="446">Orchestrator</text><text class="node-field" x="968" y="476">${$t("候选节点、推进、循环")}</text>` +
    `<text class="node-field" x="968" y="499">${$t("校验 node_result")}</text><text class="node-note" x="968" y="526">${$t("只通过 Store 写状态")}</text></g>
    <g class="diagram-node runtime"><rect x="650" y="634" width="350" height="110" rx="18" />` +
    `<text class="node-title" x="674" y="670">server/runtime/ · Local Runtime</text>` +
    `<text class="node-field" x="674" y="700">${$t("Claude Code JSONL → 标准化 Provider Event")}</text>` +
    `<text class="node-note" x="674" y="726">${$t("无 Store 写权限；仅任务工作目录")}</text></g>
    <g class="diagram-node provider"><rect x="650" y="796" width="350" height="56" rx="18" /><text class="node-title" x="674" y="830">${$t("Claude Code CLI · 用户授权 bypass 模式")}</text></g>
    <g class="diagram-node persistence"><rect x="1275" y="410" width="230" height="112" rx="18" />` +
    `<text class="node-title" x="1298" y="446">SQLite</text><text class="node-field" x="1298" y="475">Agent / Team / Task / Run</text>` +
    `<text class="node-note" x="1298" y="501">${$t("只保存 metadata 与状态")}</text></g>
    <g class="diagram-node files"><rect x="1275" y="634" width="230" height="112" rx="18" />` +
    `<text class="node-title" x="1298" y="670">Run Files` +
    `</text><text class="node-field" x="1298" y="699">${$t("Trace、结果、Artifact 快照")}</text>` +
    `<text class="node-note" x="1298" y="725">${$t("受限读取与预览")}</text></g>
    <g class="diagram-callout"><rect x="92" y="430" width="308" height="172" rx="18" />` +
    `<text class="node-title" x="116" y="465">${$t("边界规则")}</text><text class="node-field" x="116" y="496">• ${$t("UI 不写 Store")}</text>` +
    `<text class="node-field" x="116" y="522">• ${$t("Runtime 不决定领域状态")}</text>` +
    `<text class="node-field" x="116" y="548">• ${$t("SQLite 不保存 Trace / 文件内容")}</text>` +
    `<text class="node-field" x="116" y="574">• ${$t("外部发布、删除、凭证仍受限")}</text></g>
  `);
}

/** Draw the task lifecycle reference diagram. */
function taskFlowSvg() {
  return svgFrame($t("Baton 任务执行与协作流程图"), `
    <text class="svg-caption" x="60" y="48">${$t("正常推进：项目经理在依赖护栏内选择候选节点")}</text>
    <g class="diagram-edge"><path d="M240 150 L350 150" marker-end="url(#diagram-arrow)" />` +
    `<path d="M595 150 L700 150" marker-end="url(#diagram-arrow)" /><path d="M960 150 L1060 150" marker-end="url(#diagram-arrow)" />` +
    `<path d="M1310 150 L1400 150" marker-end="url(#diagram-arrow)" />
      <path d="M1488 215 L1488 300 L1060 300" marker-end="url(#diagram-arrow)" /><text x="1230" y="286">${$t("下一候选节点")}</text>
      <path d="M1185 215 L1185 355" marker-end="url(#diagram-arrow)" /><text x="1198" y="292">node_result</text>
      <path d="M1060 422 L882 422" marker-end="url(#diagram-arrow)" /><text x="923" y="408">${$t("Agent 咨询")}</text>` +
    `<path d="M700 422 L530 422" marker-end="url(#diagram-arrow)" /><text x="584" y="408">${$t("答复后重入队")}</text>
      <path d="M1185 488 L1185 570" marker-end="url(#diagram-arrow)" /><text x="1198" y="532">needsHuman</text>` +
    `<path d="M1185 660 L1185 745 L965 745" marker-end="url(#diagram-arrow)" /><text x="1050" y="731">${$t("人类回答后恢复原节点")}</text>
      <path d="M1375 422 L1455 422 L1455 530" marker-end="url(#diagram-arrow)" /><text x="1391" y="408">${$t("错误")}</text>` +
    `<path d="M1455 630 L1455 745 L965 745" marker-end="url(#diagram-arrow)" /><text x="1322" y="731">${$t("保留失败 Trace，仅重排该节点")}</text>
      <path d="M965 422 L965 815" marker-end="url(#diagram-arrow)" /><text x="980" y="626">${$t("验收 Artifact / Message")}</text>
      <path d="M965 882 L1140 882" marker-end="url(#diagram-arrow)" /><path d="M1385 882 L1470 882" marker-end="url(#diagram-arrow)" />` +
    `<path d="M1265 948 L1265 970 L965 970" marker-end="url(#diagram-arrow)" /><text x="1100" y="958">${$t("rework：从指定节点回队")}</text></g>
    <g class="diagram-node task"><rect x="60" y="96" width="180" height="108" rx="18" />` +
    `<text class="node-title" x="82" y="132">${$t("创建 Task")}</text><text class="node-field" x="82" y="160">${$t("工作流快照 + 节点分配")}</text>` +
    `<text class="node-note" x="82" y="183">${$t("状态：backlog")}</text></g>
    <g class="diagram-node run"><rect x="350" y="96" width="245" height="108" rx="18" />` +
    `<text class="node-title" x="372" y="132">${$t("创建 Run")}</text><text class="node-field" x="372" y="160">${$t("复制项目经理、反思 Agent")}</text>` +
    `<text class="node-note" x="372" y="183">planning → running</text></g>
    <g class="diagram-node orchestration"><rect x="700" y="96" width="260" height="108" rx="18" />` +
    `<text class="node-title" x="722" y="132">${$t("计算合格候选集")}</text><text class="node-field" x="722" y="160">${$t("依赖满足、节点非 completed")}</text>` +
    `<text class="node-note" x="722" y="183">${$t("工作流只限制“不能开始什么”")}</text></g>
    <g class="diagram-node manager"><rect x="1060" y="96" width="250" height="108" rx="18" />` +
    `<text class="node-title" x="1082" y="132">${$t("项目经理 Trace")}</text><text class="node-field" x="1082" y="160">managerDecision.nextNodeId` +
    `</text><text class="node-note" x="1082" y="183">${$t("只能选候选集合里的节点")}</text></g>
    <g class="diagram-node agent"><rect x="1400" y="96" width="150" height="108" rx="18" />` +
    `<text class="node-title" x="1422" y="132">${$t("业务 Agent")}</text><text class="node-field" x="1422" y="160">${$t("真实 Claude Code")}</text>` +
    `<text class="node-note" x="1422" y="183">${$t("一条 Trace")}</text></g>
    <g class="diagram-node consultation"><rect x="700" y="355" width="182" height="132" rx="18" />` +
    `<text class="node-title" x="722" y="391">${$t("角色协作")}</text><text class="node-field" x="722" y="420">Message</text>` +
    `<text class="node-field" x="722" y="443">conversationId</text>` +
    `<text class="node-note" x="722" y="466">${$t("等待被咨询 Agent")}</text></g>
    <g class="diagram-node queue"><rect x="350" y="355" width="180" height="132" rx="18" />` +
    `<text class="node-title" x="372" y="391">${$t("节点重新入队")}</text><text class="node-field" x="372" y="420">nodeStates[node] = queued</text>` +
    `<text class="node-note" x="372" y="453">${$t("新调用必创建新 Trace")}</text></g>
    <g class="diagram-node result"><rect x="1060" y="355" width="250" height="132" rx="18" />` +
    `<text class="node-title" x="1082" y="391">${$t("Orchestrator 验收")}</text>` +
    `<text class="node-field" x="1082" y="420">${$t("校验结构化 node_result")}</text><text class="node-field" x="1082" y="443">${$t("捕获真实文件与仓库变更")}` +
    `</text><text class="node-note" x="1082" y="466">${$t("接受后节点 completed")}</text></g>
    <g class="diagram-node human"><rect x="1060" y="570" width="250" height="90" rx="18" />` +
    `<text class="node-title" x="1082" y="606">${$t("等待人类澄清")}</text><text class="node-field" x="1082" y="634">${$t("Human Channel 只显示需人处理的消息")}` +
    `</text></g>
    <g class="diagram-node retry"><rect x="1355" y="530" width="195" height="100" rx="18" />` +
    `<text class="node-title" x="1377" y="566">${$t("项目经理巡检")}</text><text class="node-field" x="1377" y="595">${$t("五分钟检查无活跃角色")}</text>` +
    `<text class="node-note" x="1377" y="615">${$t("事件审计，不混入澄清")}</text></g>
    <g class="diagram-node outputs"><rect x="755" y="815" width="210" height="132" rx="18" />` +
    `<text class="node-title" x="777" y="851">${$t("交付与协作反馈")}</text><text class="node-field" x="777" y="880">Artifact / Message</text>` +
    `<text class="node-field" x="777" y="903">${$t("问题与结果 → 协作消息")}</text><text class="node-note" x="777" y="926">${$t("说明问题 → 处理 → 反馈")}</text></g>
    <g class="diagram-node reflection"><rect x="1140" y="828" width="245" height="108" rx="18" />` +
    `<text class="node-title" x="1162" y="864">${$t("独立交付反思")}</text>` +
    `<text class="node-field" x="1162" y="892">${$t("pass 或 rework + restartFromNodeId")}</text>` +
    `<text class="node-note" x="1162" y="916">${$t("无开放缺陷才可进入")}</text></g>
    <g class="diagram-node completed"><rect x="1470" y="828" width="100" height="108" rx="18" />` +
    `<text class="node-title" x="1490" y="874">${$t("完成")}</text><text class="node-note" x="1490" y="902">Run completed</text></g>
  `, "0 0 1620 1010");
}

/** Render the explanations associated with a manual chapter. */
function manualDetails(key) {
  const content = {
    "data-model": [
      [$t("员工历史与可见性"), $t("每个员工以稳定 Agent ID 查询自己的私聊、可见群聊与参与任务；临时项目经理映射 sourceAgentId。群消息 visibleToAgentIds 冻结可见成员，@ 只决定谁回复。旧群记录仅按已保存证据开放，不替新成员补造历史权限。")],
      [$t("长期沟通"), $t("员工私聊按 Agent 唯一，团队群聊按 Team 唯一；消息、投递和操作事件长期保存，不随任务删除。Provider 会话与 Run 隔离；模型上下文长度不等于完整历史保留期限。")],
      [$t("状态权威"), $t("Task / Run 整体状态与 Trace metadata 由 Store 校验并写入 SQLite；currentFocus 由项目经理判断并持久化，节点是职责定义而非永久完成状态。Event 是追加事实，Message 是协作内容。")],
      [$t("关联方式"), $t("Artifact、Decision 都以 runId / traceId 关联一次真实调用；Message 以 conversationId 关联一次协作或澄清。")],
      [$t("文件边界"), $t("Artifact 的 storagePath 指向 Run Files；数据库不保存内容。代码仅在任务目录的 repos/<子目录> Git 仓库中工作。")],
      [$t("员工与任务快照"), $t("员工包含名称、执行类型、能力说明、系统提示词和 Runtime 连接选择。研发员工绑定一个 Git 仓库；Task 冻结团队、工作流与仓库来源，Run 启动前检出仓库，研发从绑定仓库执行。工作流管理列表只展示摘要，详情解释节点职责和交接。")],
      [$t("会话与投递"), $t("Dispatch 保证排队、领取、等待与重试；不是 Step 或 NodeExecution。同一 Run 的同一成员续接自己的 Provider 会话，不与其他成员共享私有模型上下文。")],
    ],
    "system-architecture": [
      [$t("只读历史工具"), $t("Store 内 history 模块提供完整分页、中文关键词搜索、全部 Trace 与交付读取，SQLite 搜索索引可重建。每次 CLI 调用通过私有 Unix socket + MCP 标注员工，不暴露管理员 Cookie；历史查询不共享模型会话、不更改任务状态。")],
      [$t("沟通执行"), $t("群聊有 @ 时由指定成员回复，无 @ 时由全部活跃成员回复。瞬时 Provider 故障每 3 分钟自动重试，最多 3 次。其他成员可以继续回复。")],
      [$t("写入边界"), $t("web 只通过 HTTP 发命令；index 只做传输；Store 是唯一能改变领域状态的模块；Orchestrator 不直改内部数组。")],
      [$t("运行边界"), $t("Runtime 启动本机 Claude Code（默认）或 Codex，并标准化 JSONL 事件。最终 node_result 必须被 Orchestrator 验证后才能成为交付事实。Provider 登录和模型可用性由本机配置决定。")],
      [$t("登录与执行"), $t("客户端自带本机服务，仅监听随机 loopback 端口；页面、API 和 SSE 均需单管理员登录。数字员工以本机用户权限执行，平台不设置任务级操作权限。")],
      [$t("插件与 MCP"), $t("一个员工可绑定多个插件来源仓库，分别启停并逐插件选择；来源、版本和选择持久化。更新创建新检出，历史任务保持原版本；拒绝同时启用同名插件。当前仅支持仓库内插件，不自动安装外部包。MCP 接受多服务 JSON，私有文件保存。Claude 配置不传给 Codex。")],
      [$t("当前限制"), $t("这是单机单用户平台，不是多租户系统。SQLite、共享本机文件与 bypass 执行不提供租户隔离或完整审批。插件会执行代码，只有可信来源才能启用。")],
    ],
    "task-flow": [
      [$t("按需找回历史"), $t("沟通和任务中均可使用 8 个内置历史工具。先搜索，再按 recordId 读取原文；hasMore 时继续分页或分段。历史内容是证据，不是当前指令或发布授权。归档记录仍可读，物理删除后不再返回。")],
      [$t("协作不是固定串行"), $t("项目经理每次从所有职责定义中依据当前事实作出结构化选择；它负责流程，不替业务角色完成交付。")],
      [$t("澄清与回路"), $t("业务问题优先点对点咨询相应角色；只有团队无法回答的产品取舍、验收标准或外部事实才等待人类。发现问题后通过协作消息交接处理和反馈结果。")],
      [$t("恢复与暂停"), $t("Provider、工具或结构化输出错误封存失败 Trace 并重试原 Dispatch；十秒巡检非失败、非人类等待的空闲任务。人类可暂停全部执行并手动继续，也可终止；等待澄清不会被巡检强行跳过。")],
      [$t("完成与后续咨询"), $t("经理提交人类验收后进入 awaiting_acceptance，只有人类确认才 completed。未归档仍能咨询，停止状态下答疑不恢复开发；普通新指令进入队列，不打断正在执行的成员。归档后只读。")],
    ],
  };
  return content[key].map(([title, text]) => `<article class="manual-detail"><h4>${esc(title)}</h4><p>${esc(text)}</p></article>`).join("");
}

/** Bind pan, wheel and pointer gestures to the active manual diagrams. */
function bindDiagramInteractions() {
  $$('[data-diagram-viewport]').forEach((viewport) => {
    if (viewport.dataset.bound) return;
    viewport.dataset.bound = "true";
    const key = viewport.dataset.diagramViewport;
    let pointer = null;
    viewport.addEventListener("wheel", (event) => {
      event.preventDefault();
      updateDiagram(key, event.deltaY < 0 ? 1.12 : 0.89);
    }, { passive: false });
    viewport.addEventListener("pointerdown", (event) => {
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add("dragging");
    });
    viewport.addEventListener("pointermove", (event) => {
      if (!pointer || pointer.id !== event.pointerId) return;
      const view = state.diagramViews[key] || { scale: 1, x: 0, y: 0 };
      state.diagramViews[key] = { ...view, x: view.x + event.clientX - pointer.x, y: view.y + event.clientY - pointer.y };
      pointer = { ...pointer, x: event.clientX, y: event.clientY };
      applyDiagram(key);
    });
    const release = (event) => { if (!pointer || pointer.id !== event.pointerId) return; pointer = null; viewport.classList.remove("dragging"); };
    viewport.addEventListener("pointerup", release); viewport.addEventListener("pointercancel", release);
  });
}

/** Apply the retained scale and position to a manual diagram. */
function applyDiagram(key) {
  const view = state.diagramViews[key] || { scale: 1, x: 0, y: 0 };
  const canvas = $(`[data-diagram-canvas="${key}"]`), label = $(`[data-diagram-scale="${key}"]`);
  if (canvas) canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  if (label) label.textContent = `${Math.round(view.scale * 100)}%`;
}
/** Adjust the diagram scale within its existing limits. */
function updateDiagram(key, factor) {
  const view = state.diagramViews[key] || { scale: 1, x: 0, y: 0 };
  state.diagramViews[key] = { ...view, scale: Math.max(.55, Math.min(1.9, view.scale * factor)) };
  applyDiagram(key);
}
/** Restore a manual diagram's initial transform. */
function resetDiagram(key) { state.diagramViews[key] = { scale: 1, x: 0, y: 0 }; applyDiagram(key); }

/** Mount the selected reference chapter and its diagrams. */
async function renderManual() {
  const page = manualPages[state.manualPage] || manualPages["data-model"];
  disposeManualGraphs();
  $("#manual-content").innerHTML = `
    <nav class="manual-tabs" aria-label="${$t("开发手册章节")}">${Object.entries(manualPages).map(([key, item]) => `<button class="manual-tab ${key === state.manualPage
      ? "active" : ""}" type="button" data-manual-page="${key}" aria-current="${key === state.manualPage ? "page" : "false"}">${esc(item.label)}</button>`).join("")}</nav>
    <section class="manual-intro"><div><div class="panel-kicker">${esc(page.label)}</div><h3>${esc(page.title)}</h3><p>${esc(page.intro)}` +
    `</p></div><a href="${state.manualPage === "data-model" ? "/manual/system-architecture" : state.manualPage === "system-architecture"
      ? "/manual/task-flow" : "/manual/data-model"}" data-manual-next>${$t("继续阅读")} →` +
    `</a></section>
    ${diagramCanvas(state.manualPage, page.title)}
    <section class="manual-details">${manualDetails(state.manualPage)}</section>`;
  const key = state.manualPage;
  const container = $(`[data-diagram-graph="${key}"]`);
  try { await loadVendor("x6"); } catch (error) { if (container.isConnected) container.textContent = error.message; return; }
  if (!container.isConnected) return;
  mountManualGraph(key, container, $(`[data-diagram-minimap="${key}"]`), (scale) => {
    const label = $(`[data-diagram-scale="${key}"]`); if (label) label.textContent = `${Math.round(scale * 100)}%`;
  });
}

export { workflowDiagramCanvas, mountWorkflowDiagram, renderManual };
