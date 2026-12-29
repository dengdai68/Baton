import { html, setHtml } from "./html.mjs";
import { $t } from "../client/i18n.mjs";
import { workflowConnections } from '/client/workflow-description.mjs';
import {routeGraphEdge,formatWorkflowLayout,attachWorkflowViewport} from './workflow-layout.mjs';
const instances = new Map();
// Canvas grid images need resolved colors; SVG shapes inherit the same tokens.
function graphColor(container, token) {
  const probe = document.createElement('span'); probe.hidden = true; container.append(probe);
  probe.style.color = `var(${token})`; const color = getComputedStyle(probe).color;
  probe.remove(); return color;
}
const palette = {
  default: { fill: "var(--bg-raised)", stroke: "var(--border)" }, agent: { fill: "var(--accent-soft)", stroke: "var(--accent-border)" },
  task: { fill: "var(--accent-soft)", stroke: "var(--accent-border)" }, flow: { fill: "var(--bg-raised)", stroke: "var(--border)" },
  warm: { fill: "var(--st-attention-bg)", stroke: "var(--st-attention-border)" }, danger: { fill: "var(--st-failed-bg)", stroke: "var(--st-failed-border)" }, storage: { fill: "var(--st-done-bg)", stroke: "var(--st-done-border)" }, dark: { fill: "var(--bg-active)", stroke: "var(--bg-active)" },
};
const portGroups = ["top", "right", "bottom", "left"].reduce((groups, side) => ({ ...groups, [side]: { position: side, attrs: { circle: { r: 3.5, magnet: true, stroke: "var(--border-strong)", strokeWidth: 1.5, fill: "var(--bg-subtle)" } } } }), {});
const ports = { groups: portGroups, items: ["top", "right", "bottom", "left"].map((id) => ({ id, group: id })) };

function card(id, x, y, width, height, title, lines, tone = "default") {
  const colors = palette[tone] || palette.default;
  return { id, shape: "rect", x, y, width, height, ports, attrs: { body: { rx: 8, ry: 8, fill: colors.fill, stroke: colors.stroke, strokeWidth: 1.2 }, label: { text: [title, ...lines].join("\n"), fill: tone === "dark" ? "var(--text)" : "var(--text)", fontSize: 12, fontWeight: 500, textAnchor: "middle", textVerticalAnchor: "middle", lineHeight: 20 } } };
}
function edge(source, sourcePort, target, targetPort, label, options = {}) {
  const router = options.router === "normal"
    ? { name: "normal" }
    : { name: "manhattan", args: { padding: 20, step: 12, startDirections: [sourcePort], endDirections: [targetPort] } };
  return { source: { cell: source, port: sourcePort }, target: { cell: target, port: targetPort }, router, vertices: options.vertices || [], connector: { name: "rounded", args: { radius: 8 } }, attrs: { line: { stroke: options.dashed ? "var(--border-strong)" : "var(--text-tertiary)", strokeWidth: 1.6, strokeDasharray: options.dashed ? "6 5" : "", targetMarker: { name: "block", width: options.markerWidth || 8, height: options.markerHeight || 6, ...(options.markerRefX === undefined ? {} : {refX:options.markerRefX}) } } }, labels: label ? [{ position: options.position ?? .5, attrs: { label: { text: label, fill: "var(--text-secondary)", fontSize: 11 }, body: { fill: "var(--bg-subtle)", stroke: "var(--border)", strokeWidth: 1, rx: 4, ry: 4, ref: "label", refWidth: "140%", refHeight: "150%", refX: "-20%", refY: "-25%" } } }] : [] };
}

/* 工作流优先保留已保存的节点坐标和四边端口。缺少坐标时先提供稳定布局，
 * 画布就绪后由 ELK 整理；缩放与只读整理不会写回模板或 Task 快照。 */
function workflowDefinition(workflow, { focus = {}, assignments = {}, agentsById = {}, compact = false } = {}) {
  const nodes = workflow?.nodes || [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const depthFor = (node, visiting = new Set()) => {
    if (!node || visiting.has(node.id)) return 0;
    const dependencies = (node.dependsOn || []).map((id) => byId.get(id)).filter(Boolean);
    return dependencies.length ? Math.max(...dependencies.map((dependency) => depthFor(dependency, new Set([...visiting, node.id])))) + 1 : 0;
  };
  const columns = new Map();
  nodes.forEach((node) => {
    const depth = depthFor(node);
    columns.set(depth, [...(columns.get(depth) || []), node]);
  });
  // Six standard delivery nodes must remain readable in the compact views.
  // Keep the logical canvas just wider than its card chain; a fixed 300px
  // minimum here previously forced the browser to scale the whole diagram down.
  const positioned = true;
  const nodeWidth = compact ? 168 : 242;
  const nodeHeight = compact ? 64 : 108;
  const xGap = compact ? 50 : 132;
  const yGap = compact ? 28 : 56;
  const top = compact ? 22 : 74;
  const maxRows = Math.max(1, ...[...columns.values()].map((items) => items.length));
  const width = Math.max(720, 60 + columns.size * (nodeWidth + xGap));
  const height = Math.max(compact ? 120 : 300, top * 2 + maxRows * nodeHeight + Math.max(0, maxRows - 1) * yGap);
  const positions = new Map();
  [...columns.entries()].forEach(([depth, items]) => {
    const columnHeight = items.length * nodeHeight + Math.max(0, items.length - 1) * yGap;
    const offset = Math.max(top, Math.round((height - columnHeight) / 2));
    items.forEach((node, index) => positions.set(node.id, { x: compact ? 30 + depth * (nodeWidth + xGap) : 72 + depth * (nodeWidth + xGap), y: offset + index * (nodeHeight + yGap) }));
  });
  const toneFor = (node) => {
    const state = focus[node.id];
    if (state === "completed") return "storage";
    if (state === "running") return "task";
    if (state === "blocked") return "warm";
    return "flow";
  };
  return {
    nodes: nodes.map((node) => {
      const position = node.position || positions.get(node.id);
      const state = focus[node.id];
      const assigned = agentsById[assignments[node.id]];
      const owner = assigned?.name || node.ownerRole || $t("未分配角色");
      const labels = { pending:$t("未开始"), running:$t("进行中"), completed:$t("已完成"), skipped:$t("已跳过"), blocked:$t("已阻塞") };
      const result=card(node.id, position.x, position.y, positioned ? 140 : nodeWidth, positioned ? (node.type==='condition'?76:52) : nodeHeight, node.title || node.id, positioned ? [] : [node.type==='condition'?$t("条件判断"):node.id, state ? `${owner} · ${labels[state]}` : owner], toneFor(node));
      if(positioned)result.attrs.label={...result.attrs.label,fontSize:12,lineHeight:16,textWrap:{width:node.type==='condition'?80:116,height:36,ellipsis:true}};
      if(node.type==='condition'){result.attrs.body.fill='var(--st-planning-bg)';result.attrs.body.stroke='var(--st-planning-border)';result.shape='polygon';result.attrs.body.refPoints='0,50 50,0 100,50 50,100';result.attrs.label.fontSize=compact?11:12;}
      return result;
    }),
    edges: workflowConnections(workflow).filter(link => byId.has(link.source) && byId.has(link.target)).map(link =>
      ({...edge(link.source, link.sourcePort || 'right', link.target, link.targetPort || 'left', (link.condition || link.description || (link.dependency ? $t("前置依赖") : $t("交接"))).replace(/\s+/g,' ').slice(0,24), {position:.5,markerWidth:10,markerHeight:8,markerRefX:-1.6}),data:{workflowEdge:link}})),
  };
}

function requireX6() {
  if (!globalThis.X6?.Graph) throw new Error($t("关系图引擎未加载；请刷新页面后重试。"));
  return globalThis.X6;
}
function requireElk() {
  if (typeof globalThis.ELK !== "function") throw new Error($t("关系图布局引擎未加载；请刷新页面后重试。"));
  return new globalThis.ELK();
}
function updateScale(key, onViewport) { const item = instances.get(key); if (item) onViewport?.(item.graph.zoom()); }

function disposeGraph(key) {
  const item = instances.get(key);
  if (!item) return;
  item.disposeInteractions?.();
  item.observer?.disconnect();
  item.graph.dispose();
  instances.delete(key);
}
function disposeMatching(prefix) {
  [...instances.keys()].filter((key) => key.startsWith(prefix)).forEach(disposeGraph);
}
export function disposeWorkflowGraphs(scope) {
  disposeMatching(`workflow:${scope}:`);
}
function fitGraph(graph, key, onViewport) {
  graph.zoomToFit({ padding: 28, maxScale: 1.08 });
  updateScale(key, onViewport);
}

function mountGraph(key, definition, container, onViewport, { elkLayout = false } = {}) {
  disposeGraph(key);
  if (!definition || !container) return null;
  try {
    const { Graph } = requireX6();
    const graph = new Graph({ container, width: container.clientWidth, height: container.clientHeight, panning: { enabled: true, eventTypes: ["leftMouseDown"] }, mousewheel: { enabled: false }, interacting: { magnetConnectable:false, nodeMovable: false, edgeMovable: false, edgeLabelMovable: false, arrowheadMovable: false, vertexMovable: false }, connecting: { connectionPoint: "anchor" }, background: { color: graphColor(container, "--bg-subtle") }, grid: { visible: true, type: "dot", args: { color: graphColor(container, "--border"), thickness: 1 } } });
    definition.nodes.forEach((node) => graph.addNode(node)); definition.edges.forEach((item) => graph.addEdge(item));
    const viewport = container.closest(".diagram-viewport") || container;
    const observer = new ResizeObserver(() => { graph.resize(viewport.clientWidth, viewport.clientHeight); });
    observer.observe(viewport);
    const viewportController=attachWorkflowViewport(graph,viewport,onViewport);
    const disposeInteractions = () => viewportController.dispose();
    instances.set(key,{graph,observer,disposeInteractions,definition,viewportController,onViewport});
    updateWorkflowRoutes(graph);
    graph.on("scale translate", () => updateScale(key, onViewport));
    const ready=()=>{if(instances.get(key)?.graph!==graph)return;container.dataset.ready='true';container.closest('.workflow-diagram')?.querySelectorAll('[data-workflow-view]').forEach(button=>button.disabled=false);};
    requestAnimationFrame(() => {
      if(elkLayout){void formatWorkflowGraphByKey(key).catch(()=>fitGraph(graph,key,onViewport)).finally(ready);return;}
      fitGraph(graph, key, onViewport);
      ready();
    });
    return graph;
  } catch (error) { setHtml(container, html`<div class="diagram-engine-error">${error.message}</div>`); return null; }
}
export function mountWorkflowGraph(scope, key, container, workflow, options, onViewport) {
  return mountGraph(`workflow:${scope}:${key}`, workflowDefinition(workflow, options), container, onViewport, {elkLayout:!(workflow.nodes || []).some(node=>node.position)});
}
function graphFor(key) { return instances.get(key)?.graph; }
export function zoomWorkflowGraph(scope,key,amount){const item=instances.get(`workflow:${scope}:${key}`);if(item)item.viewportController?.zoom(item.graph.zoom()*(amount>0?1.2:1/1.2));}
export function fitWorkflowGraph(scope, key, onViewport) { const fullKey = `workflow:${scope}:${key}`; const graph = graphFor(fullKey); if (!graph) return; graph.zoomToFit({ padding: 42, maxScale: 1 }); updateScale(fullKey, onViewport); }

function updateWorkflowRoutes(graph) {
  const nodes=graph.getNodes().map(node=>({id:node.id,position:node.position(),...node.size()}));
  for(const edge of graph.getEdges())routeGraphEdge(edge,nodes,edge.getData().workflowEdge);
}
async function formatWorkflowGraphByKey(key) {
  const item=instances.get(key);if(!item)return;
  const nodes=item.graph.getNodes().map(node=>({id:node.id,...node.size()})),edges=item.graph.getEdges().map(edge=>edge.getData().workflowEdge);
  const positions=await formatWorkflowLayout(nodes,edges,requireElk());if(instances.get(key)!==item)return;
  for(const result of positions)item.graph.getCellById(result.id).position(result.position);
  for(const edge of item.graph.getEdges()){const data={...edge.getData().workflowEdge};delete data.sourcePort;delete data.targetPort;edge.setData({workflowEdge:data});}
  updateWorkflowRoutes(item.graph);fitGraph(item.graph,key,item.onViewport);
}
export function formatWorkflowGraph(scope,key){return formatWorkflowGraphByKey(`workflow:${scope}:${key}`);}
export function resetWorkflowGraph(scope,key){const item=instances.get(`workflow:${scope}:${key}`);item?.viewportController?.zoom(1);}
