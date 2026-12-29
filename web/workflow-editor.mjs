import { html, setHtml } from "./html.mjs";
import { $t } from "../client/i18n.mjs";
import { workflowConnections, workflowDescription } from '/client/workflow-description.mjs';
import { mountWorkflowGraph, disposeWorkflowGraphs, zoomWorkflowGraph, fitWorkflowGraph } from './workflow-graphs.mjs';

// Keep input focus stable while the preview is recalculated.
export function createWorkflowEditor(host,{workflow={},loadVendor,nameInput,onChange=()=>{}}){
  const nodes=structuredClone(workflow.nodes || []);
  const edges=workflowConnections(workflow).map(e=>({...e,dependency:e.dependency??false,handoff:e.handoff??true}));
  const outgoing=id=>edges.filter(e=>e.source===id);
  const unique=(prefix,list)=>{let i=1;while(list.some(x=>x.id===prefix+i))i++;return prefix+i;};
  let selected=nodes[0],disposed=false,preview=false,timer;
  host.className='workflow-canvas-editor';
  setHtml(host,html`<div class="workflow-editor-error" role="alert" hidden></div>
    <div class="wf-tabs">${[$t("节点"),$t("预览"),$t("编辑")].map((label,i)=>html`<button type="button" class="small-button" data-pane="${i}">${label}</button>`)}</div>
    <div class="wf-grid" data-pane="0">
      <section><h3>${$t("工作流信息")}</h3><label>${$t("总体说明")}<textarea rows="4" id="workflow-description" maxlength="20000">${workflow.description||''}</textarea></label>
      <h3>${$t("节点")}</h3><div class="wf-list"></div><button type="button" class="small-button" data-act="add">${$t("添加节点")}</button></section>
      <section class="wf-center"><header><strong>${$t("流程预览")}</strong>
      <button type="button" class="small-button" data-act="minus" aria-label="${$t("缩小工作流")}">−</button>
      <button type="button" class="small-button" data-act="fit">${$t("适应画布")}</button>
      <button type="button" class="small-button" data-act="plus" aria-label="${$t("放大工作流")}">＋</button></header>
      <div class="wf-map" tabindex="0"></div><pre hidden></pre></section>
      <section class="wf-panel"></section></div>`);
  const q=s=>host.querySelector(s),grid=q('.wf-grid'),map=q('.wf-map'),description=q('#workflow-description');
  const value=()=>({name:nameInput.value.trim(),description:description.value.trim(),nodes:nodes.map(n=>({...n,
    dependsOn:edges.filter(e=>e.target===n.id&&e.dependency).map(e=>e.source),
    handoffFrom:edges.filter(e=>e.target===n.id&&e.handoff).map(e=>e.source)})),edges:edges.map(e=>({...e}))});
  const initial=JSON.stringify(value());
  const available=()=>nodes.filter(n=>n!==selected&&!outgoing(selected.id).some(e=>e.target===n.id));
  const pane=i=>{grid.dataset.pane=String(i);host.querySelectorAll('button[data-pane]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.pane===String(i))));};
  function list(){
    const sorted=[],seen=new Set(),queue=nodes.slice(0,1);
    while(queue.length){
      const n=queue.shift();if(!n||seen.has(n))continue;
      sorted.push(n);seen.add(n);
      queue.push(...outgoing(n.id).map(e=>nodes.find(t=>t.id===e.target)));
    }
    sorted.push(...nodes.filter(n=>!seen.has(n)));
    setHtml(q('.wf-list'),html`${sorted.map((n,i)=>html`<button type="button" data-pick="${n.id}" aria-pressed="${String(n===selected)}"><span>${i+1}　${n.title||n.id}</span><small>${!seen.has(n)?$t("未连接"):i===0?$t("起点"):$t("{0} 个出口",[outgoing(n.id).length])}</small></button>`)}`);
  }
  function renderPanel(){
    const n=selected;
    if(!n){setHtml(q('.wf-panel'),html`<p>${$t("请添加至少一个节点。")}</p>`);return;}
    const links=outgoing(n.id);
    const field=(key,label)=>html`<label>${label}<textarea rows="3" maxlength="20000" data-field="${key}">${key==='artifactPaths'?(n[key]||[]).join('\n'):n[key]||''}</textarea></label>`;
    setHtml(q('.wf-panel'),html`<h3>${$t("编辑节点")} · <strong data-selected-title>${n.title}</strong></h3>
      <label>${$t("节点名称")}<input data-field="title" value="${n.title}"></label>
      ${field('description',$t("节点说明"))}${field('deliverable',$t("交付要求"))}
      <h3>${$t("出口")}</h3>
      ${links.map(e=>html`<fieldset data-link="${e.id}"><legend><strong data-selected-title>${e.condition?.trim()||$t("默认出口")}</strong></legend>
        <label>${$t("说明")}<input maxlength="2000" data-field="condition" value="${e.condition||''}" placeholder="${$t("留空为默认出口")}"></label>
        <label>${$t("去向")}<select data-field="target">${nodes.filter(t=>t.id===e.target||available().includes(t)).map(t=>html`<option value="${t.id}" ${t.id===e.target?'selected':''}>${t.title||t.id}</option>`)}</select></label>
        <details><summary>${$t("更多要求")}</summary>${fieldForEdge(e)}
        <label><input type="checkbox" data-field="dependency" ${e.dependency?'checked':''}>${$t("前置依赖")}</label>
        <label><input type="checkbox" data-field="handoff" ${e.handoff?'checked':''}>${$t("交接")}</label></details>
        <button type="button" class="small-button" data-act="unlink">${$t("移除")}</button></fieldset>`)}
      <button type="button" class="small-button" data-act="link" ${available().length?'':'disabled'}>${$t("添加出口")}</button>
      <details><summary>${$t("更多要求")}</summary>${field('staffingGuidance',$t("人员需求"))}${field('artifactPaths',$t("建议交付路径"))}</details>
      ${nodes[0]!==n?html`<button type="button" class="small-button" data-act="start">${$t("设为起点")}</button>`:''}
      <button type="button" class="small-button danger" data-act="remove">${$t("删除节点")}</button>`);
  }
  function fieldForEdge(e){return html`<label>${$t("交接说明")}<textarea data-field="description">${e.description||''}</textarea></label>`;}
  function draw(){
    if(disposed)return;
    disposeWorkflowGraphs('editor');
    map.replaceChildren();
    if(preview){q('pre').textContent=workflowDescription(value());return;}
    if(!nodes.length){map.textContent=$t("请添加至少一个节点。");return;}
    if(host.dataset.ready==='true')mountWorkflowGraph('editor','draft',map,{nodes,edges},{selected:selected?.id,onSelect:pick});
  }
  function refresh(){
    q('.workflow-editor-error').hidden=true;
    onChange(JSON.stringify(value())!==initial);
    list();clearTimeout(timer);timer=setTimeout(draw,120);
  }
  function pick(id){q('.wf-panel').scrollTop=0;selected=nodes.find(n=>n.id===id);pane(2);renderPanel();refresh();}
  function click(event){
    const b=event.target.closest('button');if(!b)return;
    if(b.dataset.pane){pane(b.dataset.pane);if(b.dataset.pane==='1')draw();return;}
    if(b.dataset.pick)return pick(b.dataset.pick);
    const action=b.dataset.act;
    if(action==='fit')return fitWorkflowGraph('editor','draft');
    if(action==='minus'||action==='plus')return zoomWorkflowGraph('editor','draft',action==='plus'?1:-1);
    if(action==='add'){
      const n={id:unique('node_',nodes),title:$t("新节点"),type:'process'};
      nodes.push(n);pick(n.id);q('[data-field=title]').select();return;
    }
    if(!selected)return;
    if(action==='link'){
      const target=available()[0];if(!target)return;
      edges.push({id:unique('link_',edges),source:selected.id,target:target.id,condition:'',description:'',handoff:true,dependency:false});
    }else if(action==='unlink'){
      const id=b.closest('fieldset').dataset.link;
      edges.splice(edges.findIndex(e=>e.id===id),1);
    }else if(action==='remove'){
      if(!window.confirm($t("删除节点及其关联连线？")))return;
      for(let i=edges.length-1;i>=0;i--)if([edges[i].source,edges[i].target].includes(selected.id))edges.splice(i,1);
      nodes.splice(nodes.indexOf(selected),1);selected=nodes[0];if(!selected)pane(0);
    }else if(action==='start'){nodes.splice(nodes.indexOf(selected),1);nodes.unshift(selected);}
    else return;
    renderPanel();refresh();
    if(action==='link')host.querySelectorAll('[data-field=condition]')[outgoing(selected.id).length-1]?.focus();
  }
  function input({target}){
    const key=target.dataset.field,box=target.closest('fieldset');
    if(key){
      const item=box?edges.find(e=>e.id===box.dataset.link):selected;
      item[key]=target.type==='checkbox'?target.checked:key==='artifactPaths'?target.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean):target.value;
      if(key==='condition')box.querySelector('strong').textContent=item.condition.trim()||$t("默认出口");
      if(key==='title')q('h3 [data-selected-title]').textContent=item.title;
      if(key==='target')renderPanel();
    }
    refresh();
  }
  host.addEventListener('click',click);host.addEventListener('input',input);nameInput.addEventListener('input',refresh);
  pane(0);list();renderPanel();
  const ready=Promise.all([loadVendor('elk'),loadVendor('x6')]).then(()=>{host.dataset.ready='true';draw();}).catch(error=>{map.textContent=error.message;});
  return {ready,value,togglePreview(){preview=!preview;pane(1);map.hidden=preview;q('pre').hidden=!preview;host.closest('form').querySelector('[data-flow-action=preview]').setAttribute('aria-pressed',String(preview));draw();},
    dispose(){disposed=true;clearTimeout(timer);disposeWorkflowGraphs('editor');nameInput.removeEventListener('input',refresh);host.removeEventListener('input',input);host.removeEventListener('click',click);}};
}
