import { html, setHtml } from "./html.mjs";
import { $t } from "../client/i18n.mjs";
import { workflowConnections } from '/client/workflow-description.mjs';
import {formatWorkflowLayout,attachWorkflowViewport} from './workflow-layout.mjs';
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
const portGroups = ["top", "right", "bottom", "left"].reduce((groups, side) => ({ ...groups, [side]: { position: side, attrs: { circle: { r: 0, magnet: false, stroke: "var(--border-strong)", strokeWidth: 1.5, fill: "var(--bg-subtle)" } } } }), {});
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

// The editor and read-only views use the same topology and never write coordinates.
function workflowDefinition(workflow, { focus = {}, selected } = {}) {
  const nodes=workflow.nodes || [], links=workflowConnections(workflow);
  const labels={pending:$t("未开始"),running:$t("进行中"),completed:$t("已完成"),skipped:$t("已跳过"),blocked:$t("已阻塞")};
  return {
    nodes:nodes.map((n,i)=>{
      const state=focus[n.id],count=links.filter(l=>l.source===n.id).length;
      const info=labels[state] || (!count?$t("流程结束"):i===0?$t("流程起点"):$t("{0} 个出口",[count]));
      const active=selected===n.id || state==='running';
      const item=card(n.id,40,40+i*140,164,66,n.title||n.id,[info],active?'task':state==='completed'?'storage':state==='blocked'?'warm':'flow');
      item.attrs.label.textWrap={width:148,height:54,ellipsis:true};
      if(active)item.attrs.body.stroke='var(--accent)';
      return item;
    }),
    edges:links.map(link=>{
      const multiple=links.some(e=>e!==link&&e.source===link.source);
      const label=link.condition || (multiple?$t("默认出口"):link.dependency?$t("前置依赖"):'');
      return {...edge(link.source,'bottom',link.target,'top',label.length>12?label.slice(0,11)+'…':label,{router:'normal'}),data:{workflowEdge:link}};
    }),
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
    const observer = new ResizeObserver(() => {
      if(!viewport.clientWidth||!viewport.clientHeight||instances.get(key)?.graph!==graph)return;
      graph.resize(viewport.clientWidth,viewport.clientHeight);
      fitGraph(graph,key,onViewport);
    });
    observer.observe(viewport);
    const viewportController=attachWorkflowViewport(graph,viewport,onViewport);
    const disposeInteractions = () => viewportController.dispose();
    instances.set(key,{graph,observer,disposeInteractions,definition,viewportController,onViewport});

    graph.on("scale translate", () => updateScale(key, onViewport));
    const ready=()=>{if(instances.get(key)?.graph!==graph)return;container.dataset.ready='true';container.closest('.workflow-diagram')?.querySelectorAll('[data-workflow-view]').forEach(button=>button.disabled=false);};
    requestAnimationFrame(() => {
      if(instances.get(key)?.graph!==graph)return;
      if(elkLayout){void formatWorkflowGraphByKey(key).catch(()=>fitGraph(graph,key,onViewport)).finally(ready);return;}
      fitGraph(graph, key, onViewport);
      ready();
    });
    return graph;
  } catch (error) { setHtml(container, html`<div class="diagram-engine-error">${error.message}</div>`); return null; }
}
export function mountWorkflowGraph(scope, key, container, workflow, options, onViewport) {
  const graph=mountGraph(`workflow:${scope}:${key}`, workflowDefinition(workflow, options), container, onViewport, {elkLayout:true});
  if(options?.onSelect)graph?.on('node:click',({node})=>options.onSelect(node.id));
  return graph;
}
function graphFor(key) { return instances.get(key)?.graph; }
export function zoomWorkflowGraph(scope,key,amount){const item=instances.get(`workflow:${scope}:${key}`);if(item)item.viewportController?.zoom(item.graph.zoom()*(amount>0?1.2:1/1.2));}
export function fitWorkflowGraph(scope, key, onViewport) { const fullKey = `workflow:${scope}:${key}`; const graph = graphFor(fullKey); if (!graph) return; graph.zoomToFit({ padding: 42, maxScale: 1 }); updateScale(fullKey, onViewport); }

function updateWorkflowRoutes(graph) {
  const nodes=graph.getNodes().map(node=>({id:node.id,position:node.position(),...node.size()}));
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const leftBound=Math.min(...nodes.map(n=>n.position.x));
  const rightBound=Math.max(...nodes.map(n=>n.position.x+n.width));
  let lane=0,rightLane=0;
  for(const cell of graph.getEdges()){
    const link=cell.getData().workflowEdge;
    const from=byId.get(link.source),to=byId.get(link.target);
    if(!from||!to)continue;
    const a=from.position,b=to.position;
    const skip=nodes.some(n=>n.position.y>a.y&&n.position.y<b.y);
    if(skip){
      const x=rightBound+80+100*rightLane++;
      cell.setSource({cell:from.id,port:'right'});cell.setTarget({cell:to.id,port:'right'});
      cell.setVertices([{x,y:a.y+from.height/2},{x,y:b.y+to.height/2}]);
      cell.setRouter({name:'normal'});cell.attr('line/stroke','var(--accent)');
    }else if(b.y<a.y){
      const left=lane%2===0,port=left?'left':'right',gap=80+Math.floor(lane++/2)*100;
      const x=left?leftBound-gap:rightBound+80+100*rightLane++;
      cell.setSource({cell:from.id,port});cell.setTarget({cell:to.id,port});
      cell.setVertices([{x,y:a.y+from.height/2},{x,y:b.y+to.height/2}]);
      cell.setRouter({name:'normal'});
      cell.attr('line/stroke','var(--st-attention)');
      cell.attr('line/strokeDasharray','6 5');
    }else{
      cell.setSource({cell:from.id,port:'bottom'});cell.setTarget({cell:to.id,port:'top'});
      cell.attr('line/stroke','var(--accent)');
      const merge=graph.getIncomingEdges(to.id)?.length>1;
      const y=merge?b.y-26:a.y+from.height+28;
      cell.setVertices([{x:a.x+from.width/2,y},{x:b.x+to.width/2,y}]);
      cell.setRouter({name:'normal'});
      if(cell.getLabels().length)cell.setLabels(cell.getLabels().map(l=>({...l,position:merge?34:-34})));
    }
  }
}
async function formatWorkflowGraphByKey(key) {
  const item=instances.get(key);if(!item)return;
  const nodes=item.graph.getNodes().map(node=>({id:node.id,...node.size()})),edges=item.graph.getEdges().map(edge=>edge.getData().workflowEdge);
  const positions=await formatWorkflowLayout(nodes,edges,requireElk());if(instances.get(key)!==item)return;
  for(const result of positions)item.graph.getCellById(result.id).position(result.position.x,result.position.y);
  for(const edge of item.graph.getEdges()){const data={...edge.getData().workflowEdge};delete data.sourcePort;delete data.targetPort;edge.setData({workflowEdge:data});}
  updateWorkflowRoutes(item.graph);fitGraph(item.graph,key,item.onViewport);
}
export function formatWorkflowGraph(scope,key){return formatWorkflowGraphByKey(`workflow:${scope}:${key}`);}
export function resetWorkflowGraph(scope,key){const item=instances.get(`workflow:${scope}:${key}`);item?.viewportController?.zoom(1);}
