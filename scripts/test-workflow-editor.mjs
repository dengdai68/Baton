import {writeStorageLocation} from '../server/storage-layout.mjs';
// Real Electron + authenticated HTTP/CLI, isolated data. Real Provider is opt-in.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import {mkdtemp,mkdir,writeFile,readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {createAuth} from '../server/auth.mjs';
import {createCatalogFixtureStore} from '../tests/fixture-store.mjs';
import {execute as cli} from '../cli/main.mjs';
const real=process.env.BATON_WORKFLOW_EDITOR_REAL==='1',bundle=process.env.BATON_WORKFLOW_EDITOR_APP;
await mkdir('.data',{recursive:true});const root=await mkdtemp(resolve('.data/workflow-editor-')),home=join(root,'home'),data=bundle?join(home,'.baton'):join(root,'client');await mkdir(home,{recursive:true});
const password=randomBytes(24).toString('hex'),auth=createAuth({databasePath:join(data,'auth.sqlite')});await auth.setAdministrator('canvas-qa',password);auth.close();
const seed=createCatalogFixtureStore({databasePath:join(data,'sqlite','baton.sqlite'),configurationDirectory:data,workspaceRoot:join(root,'work')});seed.updateWorkspaceSettings({workspaceRoot:join(root,'work')});
const seeded=seed.createWorkflowTemplate({name:'画布验收',description:'工作流编辑与文件化验收',nodes:[{id:'a',title:'整理内容',description:'原始节点正文',staffingGuidance:'保留人员要求',deliverable:'保留交付要求',artifactPaths:['reports/a/'],position:{x:40,y:70}},{id:'b',type:'condition',title:'独立检查',description:'检查交付',position:{x:350,y:70}}],edges:[]});
const members=seed.listAgents().filter(a=>['system_project_manager','agent_analyst'].includes(a.id)).map(a=>a.id),profileId=seed.listRuntimeProfiles().find(p=>p.provider==='claude-code').id;seed.close();
const env={...process.env,HOME:home,BATON_DESKTOP_DATA_ROOT:data,BATON_LOG_DIR:join(root,'logs'),...(real?{CLAUDE_CONFIG_DIR:process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude')}:{})};
await mkdir(join(root,'work','records'),{recursive:true});
await writeStorageLocation(data,{version:1,workspaceRoot:join(root,'work'),previousRuntimeRoots:[]});
const app=await electron.launch({...(bundle?{executablePath:resolve(bundle,'Contents/MacOS/Baton')}:{}),args:[...(bundle?[]:['apps/electron/main.mjs']),'--user-data-dir='+join(root,'browser-profile')],env,timeout:120000});const errors=[],evidence={root,bundle:bundle||'source',realModel:real,layouts:[]};
console.log('EVIDENCE '+root);
try {
  const page=await app.firstWindow({timeout:120000});page.on('pageerror',error=>errors.push(error.message));await page.waitForURL(/^http:\/\/127\.0\.0\.1:/,{timeout:180000});const origin=new URL(page.url()).origin;
  const api=(path,body,method=body===undefined?'GET':'POST')=>page.evaluate(async({path,body,method})=>{const response=await fetch(path,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const value=await response.json();if(!response.ok)throw new Error(value.error);return value;},{path,body,method});
  await page.goto(origin+'/login');await page.locator('#username').fill('canvas-qa');await page.locator('#password').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#account-name')?.textContent==='canvas-qa');
  const flags=['--endpoint-file',join(data,'desktop-endpoint.json'),'--session-file',join(root,'cli/session.json')];
  await cli(['auth','login','--username','canvas-qa','--password-stdin',...flags],{stdin:Readable.from([password+'\n'])});
  const flow=async()=>cli(['workflows','get',seeded.id,...flags]);
  async function openEditor(){await page.goto(origin+'/workflows');await page.getByRole('button',{name:'编辑工作流：画布验收',exact:true}).click();await page.locator('.workflow-canvas-editor[data-ready=true]').waitFor();await settle();}
  async function openDetails(name){const card=page.locator('.workflow-directory-card').filter({has:page.getByRole('button',{name:'编辑工作流：'+name,exact:true})});await card.locator('.action-menu summary').click();await card.locator('[data-workflow-details]').click();}
  async function resize(width,height){
    await app.evaluate(({BrowserWindow},{origin,width,height})=>{const win=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().startsWith(origin));if(!win)throw Error('Fixture window not found');if(win.isMinimized())win.restore();if(win.isMaximized())win.unmaximize();win.setContentSize(width,height);},{origin,width,height});
    await page.waitForFunction(({width,height})=>innerWidth===width&&innerHeight===height,{width,height});
  }
  async function settle(){await page.evaluate(()=>document.getAnimations().filter(animation=>Number.isFinite(animation.effect.getComputedTiming().endTime)).forEach(animation=>animation.finish()));}
  const edgeSelector='.workflow-editor-canvas [data-cell-id^="edge:"]';
  const edgeCount=()=>page.locator(edgeSelector).count();
  async function assertGraphCounts(nodes,edges){
    await page.waitForFunction(({nodes,edges,edgeSelector})=>
      document.querySelectorAll('.workflow-editor-canvas .x6-node').length===nodes &&
      document.querySelectorAll(edgeSelector).length===edges,{nodes,edges,edgeSelector},{timeout:3000});
  }
  const cell=id=>page.locator(`.workflow-editor-canvas [data-cell-id="${id}"]`);
  const port=(id,which)=>cell(id).locator(`circle[port="${which==='out'?'right':which==='in'?'left':which}"]`);
  const prompt=()=>page.getByLabel('提示词',{exact:true});
  const expectPort=(id,opacity)=>page.waitForFunction(({id,opacity})=>getComputedStyle(document.querySelector(`.workflow-editor-canvas [data-cell-id="${id}"] circle[port]`)).opacity===opacity,{id,opacity});
  async function assertPortVisibility(){
    await page.locator('#workflow-name').focus();const canvas=await page.locator('.workflow-editor-canvas').boundingBox();
    await page.mouse.click(canvas.x+8,canvas.y+canvas.height-8);
    await page.mouse.move(canvas.x+15,canvas.y+15);await expectPort('a','0');await expectPort('b','0');
    for(const id of ['a','b']){await cell(id).hover();await expectPort(id,'1');}
    await page.mouse.move(canvas.x+15,canvas.y+15);await expectPort('b','0');
    await page.locator('.workflow-editor-canvas').focus();for(let step=0;step<6&&!await cell('a').evaluate(el=>el===document.activeElement);step++)await page.keyboard.press('Tab');assert.equal(await cell('a').evaluate(el=>el===document.activeElement),true);await expectPort('a','1');
    await page.locator('#workflow-name').focus();await cell('a').hover();const from=await port('a','right').boundingBox();
    await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();await page.mouse.move(canvas.x+15,canvas.y+15,{steps:6});await expectPort('b','1');
    await page.mouse.up();await expectPort('a','0');await expectPort('b','0');
  }
  async function connect(source,target,sourcePort='out',targetPort='in',accepted=true,hitOffset=0){if(await page.locator('.workflow-properties-toggle').isVisible()&&await page.locator('.workflow-properties-toggle').getAttribute('aria-expanded')==='true')await page.locator('.workflow-properties-toggle').click();const before=await edgeCount();const a=await port(source,sourcePort).boundingBox(),b=await port(target,targetPort).boundingBox();assert.ok(a&&b,'visible connection ports');await page.mouse.move(a.x+a.width/2+hitOffset,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+hitOffset,b.y+b.height/2,{steps:18});await page.mouse.up();if(accepted)await page.waitForFunction(expected=>document.querySelectorAll('.workflow-editor-canvas [data-cell-id^="edge:"]').length===expected,before+1);else{await page.locator('.workflow-editor-error').filter({hasText:'最多一条出口'}).waitFor();assert.equal(await edgeCount(),before);}}
  async function select(type,id){await cell(type==='edge'?'edge:'+id:id).focus();await cell(type==='edge'?'edge:'+id:id).press('Enter');}
  async function keyboardConnect(source,target){await cell(source).focus();await cell(source).press('Shift+Enter');await cell(target).focus();await cell(target).press('Enter');}
  async function assertDiamond(id) {
    const shape=await cell(id).evaluate(node=>{const polygon=node.querySelector('polygon'),box=polygon.getBBox();return {visible:getComputedStyle(polygon).display!=='none',rectVisible:getComputedStyle(node.querySelector('rect')).display!=='none',width:box.width,height:box.height,points:polygon.getAttribute('points')};});
    assert.deepEqual(shape,{visible:true,rectVisible:false,width:176,height:80,points:'88,0 176,40 88,80 0,40'});
  }
  async function assertDirectedArrows(selector,targets,{portAlignment=false}={}) {
    const arrows=await page.locator(selector).evaluate((root,targets)=>[...root.querySelectorAll('.x6-edge path[marker-end]')].map((path,index)=>{
      const marker=document.getElementById(path.getAttribute('marker-end').match(/#([^)]*)/)[1]),shape=marker?.querySelector('path'),matrix=path.getScreenCTM(),length=path.getTotalLength();
      const at=distance=>{const point=path.getPointAtLength(distance);return new DOMPoint(point.x,point.y).matrixTransform(matrix);},end=at(length),before=at(Math.max(0,length-1)),dx=end.x-before.x,dy=end.y-before.y,norm=Math.hypot(dx,dy);
      const tip={x:end.x-dx/norm*Number(marker.getAttribute('refX')||0)*matrix.a,y:end.y-dy/norm*Number(marker.getAttribute('refX')||0)*matrix.d};
      const target=root.querySelector(`[data-cell-id="${targets[index]}"]`),body=[...target.querySelectorAll('rect,polygon')].find(node=>!node.closest('.x6-port')&&getComputedStyle(node).display!=='none'),box=body.getBoundingClientRect();
      const ports=[...target.querySelectorAll('circle[port]')].map(node=>{const b=node.getBoundingClientRect();return {distance:Math.hypot(tip.x-b.x-b.width/2,tip.y-b.y-b.height/2),radius:b.width/2,fill:getComputedStyle(node).fill,pointerEvents:getComputedStyle(node).pointerEvents};}).sort((a,b)=>a.distance-b.distance);
      const bounds=shape.getBBox(),style=getComputedStyle(shape);
      return {orient:marker.getAttribute('orient'),units:marker.getAttribute('markerUnits'),width:bounds.width,height:bounds.height,closed:/Z$/i.test(shape.getAttribute('d')),fill:style.fill,stroke:style.stroke,direction:dx*(box.x+box.width/2-end.x)+dy*(box.y+box.height/2-end.y),centerGap:ports.length?ports[0].distance/Math.abs(matrix.a):null,portFill:ports[0]?.fill,portPointerEvents:ports[0]?.pointerEvents};
    }),targets);
    assert.equal(arrows.length,targets.length);
    for(const arrow of arrows){assert.equal(arrow.orient,'auto');assert.equal(arrow.units,'userSpaceOnUse');assert.equal(arrow.width,10);assert.equal(arrow.height,8);assert.ok(arrow.closed);assert.ok(!['none','transparent','rgba(0, 0, 0, 0)'].includes(arrow.fill));assert.equal(arrow.fill,arrow.stroke);assert.ok(arrow.direction>0,'arrow follows the final segment toward its actual target');if(portAlignment){assert.ok(arrow.centerGap<.1,'arrow tip lands on its target port center');assert.equal(arrow.portFill,'none','hollow target ports preserve arrow visibility');assert.equal(arrow.portPointerEvents,'all','hollow ports retain their full pointer hit area');}}
    evidence.directedArrows??=[];evidence.directedArrows.push({selector,portAlignment,arrows});
  }
  async function assertPortEndpoints(source,target,sourcePort,targetPort,phase) {
    const metric=await page.locator('.workflow-editor-canvas').evaluate((root,{source,target,sourcePort,targetPort})=>{
      const path=root.querySelector('.x6-edge path[marker-end]'),length=path.getTotalLength(),matrix=path.getScreenCTM(),at=d=>{const p=path.getPointAtLength(d);return new DOMPoint(p.x,p.y).matrixTransform(matrix);},start=at(0),end=at(length),before=at(length-1),norm=Math.hypot(end.x-before.x,end.y-before.y),marker=document.getElementById(path.getAttribute('marker-end').match(/#([^)]*)/)[1]);
      const tip={x:end.x-(end.x-before.x)/norm*Number(marker.getAttribute('refX')||0)*matrix.a,y:end.y-(end.y-before.y)/norm*Number(marker.getAttribute('refX')||0)*matrix.d};
      const ports=id=>[...root.querySelectorAll(`[data-cell-id="${id}"] circle[port]`)].map(node=>{const b=node.getBoundingClientRect();return {side:node.getAttribute('port'),x:b.x+b.width/2,y:b.y+b.height/2,fill:getComputedStyle(node).fill,pointerEvents:getComputedStyle(node).pointerEvents};}),sources=ports(source),targets=ports(target),from=sources.find(p=>p.side===sourcePort),to=targets.find(p=>p.side===targetPort),distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)/matrix.a;
      return {sourceNearest:sources.sort((a,b)=>distance(start,a)-distance(start,b))[0].side,targetNearest:targets.sort((a,b)=>distance(tip,a)-distance(tip,b))[0].side,sourceGap:distance(start,from),tipGap:distance(tip,to),portFill:to.fill,pointerEvents:to.pointerEvents};
    },{source,target,sourcePort,targetPort});
    assert.equal(metric.sourceNearest,sourcePort);assert.equal(metric.targetNearest,targetPort);assert.ok(metric.sourceGap<.1,'source stays at the manually chosen connection point');assert.ok(metric.tipGap<.1,'target arrow stays at the manually chosen connection point');assert.equal(metric.portFill,'none');assert.equal(metric.pointerEvents,'all');
    evidence.manualPortAlignment??=[];evidence.manualPortAlignment.push({phase,source,target,sourcePort,targetPort,...metric});
  }
  async function assertCanvasVisible(){await page.waitForFunction(()=>{const canvas=document.querySelector('.workflow-editor-canvas');return canvas?.clientWidth>250&&canvas.clientHeight>250&&canvas.querySelector('svg')?.getBoundingClientRect().height>250;});assert.equal(await cell('a').count(),1);await select('node','a');await page.locator('#workflow-node-title').waitFor();}
  await resize(1320,820);await openEditor();
  const description=page.getByRole('textbox',{name:'总体说明',exact:true});
  assert.ok(await description.isEditable());
  assert.equal(await page.locator('.workflow-editor-count').count(),0);
  assert.equal(await page.locator('[data-flow-description-summary],[data-flow-action="edit-description"]').count(),0);
  assert.equal(await description.inputValue(),seeded.description);
  await description.fill('直接编辑总体说明\n保留多行');
  await page.locator('.workflow-save-state.is-dirty').waitFor();
  assert.equal(await page.locator('.workflow-editor-heading #workflow-name').count(),1);assert.equal(await page.locator('.workflow-editor-meta input').count(),0);
  assert.equal(await page.locator('.workflow-editor-advanced,.workflow-element-list,[data-flow-field=type],.workflow-edge-direction').count(),0);
  await connect('a','b');await assertDiamond('b');await assertDirectedArrows('.workflow-editor-canvas',['b'],{portAlignment:true});await page.locator('#workflow-edge-title').waitFor();await page.locator('#workflow-edge-title').fill('交给检查');await prompt().fill('交接全文 EDGE_TEXT：完成并确认文件后交给检查节点。');
  assert.equal(await cell('a').count(),1,'connecting must not leave duplicate SVG views');await select('node','a');await page.locator('#workflow-node-title').fill('整理与编写');await prompt().fill('NODE_TEXT：完整说明\n保留多行内容。');
  const body=cell('a').locator('rect').first(),box=await body.boundingBox(),size=await body.evaluate(el=>({width:el.getBBox().width,height:el.getBBox().height}));assert.equal(size.width,176);assert.equal(size.height,80);
  await page.mouse.move(box.x+45,box.y+18);await page.mouse.down();await page.mouse.move(box.x+75,box.y+48,{steps:12});await page.mouse.up();
  await page.getByRole('button',{name:'文本预览',exact:true}).click();const preview=await page.getByLabel('完整工作流文本预览').textContent();assert.match(preview,/NODE_TEXT/);assert.match(preview,/EDGE_TEXT/);assert.doesNotMatch(preview,/"x"|position/);
  await page.getByRole('button',{name:'返回画布',exact:true}).click();await assertCanvasVisible();
  await page.route('**/api/workflow-templates/'+seeded.id,route=>route.request().method()==='PUT'?route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'隔离保存失败'})}):route.continue());
  await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('.workflow-editor-error').filter({hasText:'隔离保存失败'}).waitFor();assert.equal(await prompt().inputValue(),'NODE_TEXT：完整说明\n保留多行内容。');await page.unroute('**/api/workflow-templates/'+seeded.id);
  await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});
  const saved=await flow();assert.equal(saved.description,'直接编辑总体说明\n保留多行');assert.equal(saved.edges.length,1);assert.equal(saved.edges[0].condition,'交给检查');assert.match(saved.edges[0].description,/EDGE_TEXT/);assert.notDeepEqual(saved.nodes[0].position,{x:40,y:70});assert.equal(saved.nodes[0].description,'NODE_TEXT：完整说明\n保留多行内容。');assert.equal(saved.nodes[0].staffingGuidance,'保留人员要求');assert.equal(saved.nodes[0].deliverable,'保留交付要求');assert.deepEqual(saved.nodes[0].artifactPaths,['reports/a/']);
  const task=(await api('/api/tasks',{managerAgentId:'system_project_manager',title:'冻结画布定义',objective:'仅保存，不启动',memberAgentIds:members,workflowTemplateId:seeded.id})).task;
  const input={name:saved.name,description:saved.description,nodes:saved.nodes,edges:[{...saved.edges[0],dependency:true,handoff:false},{id:'return',source:'b',target:'a',description:'CLI_RETURN：需要返工时回到编写'}]};
  input.nodes=input.nodes.map(({dependsOn,handoffFrom,...node})=>node);await cli(['workflows','update',seeded.id,'--file','-',...flags],{stdin:Readable.from([JSON.stringify(input)])});
  assert.deepEqual((await api('/api/tasks/'+task.id)).task.workflowSnapshot,task.workflowSnapshot);console.log('PASS title/prompt editing, save retention, metadata and freeze');
  for(const theme of ['light','dark'])for(const width of [1320,760]){
    await resize(width,760);
    await page.goto(origin+'/settings/appearance');await page.locator(`[name=theme][value=${theme}]`).check();await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await openEditor();
    const layout=await description.evaluate(el=>{
      const rect=el.getBoundingClientRect(), style=getComputedStyle(el), label=el.labels[0].getBoundingClientRect();
      const canvas=document.querySelector('.workflow-editor-surface').getBoundingClientRect();
      const firstLine=rect.top+el.clientTop+parseFloat(style.paddingTop)+parseFloat(style.lineHeight)/2;
      return {rows:el.rows,height:rect.height,bar:el.parentElement.offsetHeight,offset:firstLine-label.top-label.height/2,
        left:rect.left-canvas.left,gap:rect.left-label.right,right:canvas.right-rect.right,font:style.fontSize,line:style.lineHeight};
    });
    assert.deepEqual(layout,{rows:2,height:56,bar:68,offset:0,left:72,gap:12,right:12,font:'14px',line:'22px'});
    await assertPortVisibility();evidence.hoverPorts=true;await select('node','a');
    for(let round=0;round<2;round++){await page.getByRole('button',{name:'文本预览',exact:true}).click();await resize(width,740);await page.getByRole('button',{name:'返回画布',exact:true}).click();await assertCanvasVisible();}
    await page.locator('#workflow-name').focus();
    const geometry=await page.evaluate(()=>({actualTheme:document.documentElement.dataset.theme,width:innerWidth,scroll:document.documentElement.scrollWidth,saveVisible:document.querySelector('#workflow-form [type=submit]').getBoundingClientRect().bottom<=innerHeight,canvas:document.querySelector('.workflow-editor-canvas').getBoundingClientRect().width,title:document.querySelector('#workflow-name').getBoundingClientRect().height,titleWidth:document.querySelector('#workflow-name').getBoundingClientRect().width,titleFocus:(()=>{const el=document.querySelector('#workflow-name'),style=getComputedStyle(el),box=el.getBoundingClientRect(),clip=el.closest('#modal-content').getBoundingClientRect();return {font:style.fontSize,outline:style.outlineStyle,border:style.borderColor,shadow:style.boxShadow,accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),room:Math.min(box.x-clip.x,box.y-clip.y,clip.right-box.right,clip.bottom-box.bottom)};})(),promptSurface:getComputedStyle(document.querySelector('#workflow-item-description')).backgroundColor,expectedSurface:getComputedStyle(document.documentElement).getPropertyValue('--bg-subtle').trim(),properties:document.querySelectorAll('.workflow-editor-properties input,.workflow-editor-properties textarea').length}));
    assert.ok(geometry.titleWidth<=360.5);assert.equal(geometry.title,30);assert.equal(geometry.titleFocus.font,'15px');assert.equal(geometry.titleFocus.outline,'none');assert.notEqual(geometry.titleFocus.shadow,'none');assert.ok(geometry.titleFocus.room>=2,'focus ring must fit inside the clipping container');assert.equal(geometry.actualTheme,theme);assert.equal(geometry.width,width);assert.ok(geometry.scroll<=geometry.width);assert.ok(geometry.canvas>250);assert.equal(geometry.saveVisible,true);assert.equal(geometry.properties,5);assert.equal(await cell('a').evaluate(el=>getComputedStyle(el).outlineStyle),'none');const remove=page.locator('.workflow-canvas-delete');await remove.waitFor();const removeBox=await remove.boundingBox();assert.ok(Math.abs(removeBox.width-24)<1&&Math.abs(removeBox.height-24)<1);assert.equal(await prompt().evaluate(el=>getComputedStyle(el).backgroundColor),await page.evaluate(()=>{const el=document.createElement('div');el.style.background='var(--bg-subtle)';document.body.append(el);const color=getComputedStyle(el).backgroundColor;el.remove();return color;}));
    await page.screenshot({path:join(root,`title-focus-${theme}-${width}.png`)});
    const before=await body.boundingBox();await page.getByRole('button',{name:'流程节点',exact:true}).click();const after=await body.boundingBox();assert.ok(Math.abs(before.x-after.x)<1&&Math.abs(before.y-after.y)<1,'adding never recenters the existing graph: '+JSON.stringify({before,after}));
    const newcomer=await cell('node_1').locator('rect').first().boundingBox();assert.ok(newcomer.x+newcomer.width<=before.x||before.x+before.width<=newcomer.x||newcomer.y+newcomer.height<=before.y||before.y+before.height<=newcomer.y,'new node does not cover the existing node');
    await page.screenshot({path:join(root,`canvas-${theme}-${width}.png`)});evidence.layouts.push({theme,width,...geometry});await page.getByRole('button',{name:'放弃',exact:true}).click();
  }
  console.log('PASS two themes and stable insertion in wide/narrow windows');
  await openEditor();assert.equal(await cell('a').locator('circle[port]').count(),4);assert.equal(await cell('b').locator('circle[port]').count(),4);
  await page.getByRole('button',{name:'流程节点',exact:true}).click();await connect('a','node_1','bottom','top',false);await keyboardConnect('a','node_1');await page.locator('.workflow-editor-error').filter({hasText:'最多一条出口'}).waitFor();await assertGraphCounts(3,2);await page.getByRole('button',{name:'改为条件节点',exact:true}).click();await assertDiamond('a');await keyboardConnect('a','node_1');await assertGraphCounts(3,3);await page.getByRole('button',{name:'放弃',exact:true}).click();
  await openEditor();const zoom=page.locator('[data-flow-action=reset-zoom]');await page.getByRole('button',{name:'恢复 100%',exact:true}).click();assert.equal(await zoom.textContent(),'100%');await page.getByRole('button',{name:'放大画布',exact:true}).click();assert.equal(await zoom.textContent(),'120%');await page.getByRole('button',{name:'缩小画布',exact:true}).click();assert.equal(await zoom.textContent(),'100%');
  await page.locator('.workflow-editor-canvas').focus();await page.locator('.workflow-editor-canvas').press('+');assert.equal(await zoom.textContent(),'120%');await page.locator('.workflow-editor-canvas').press('0');const canvasBox=await page.locator('.workflow-editor-canvas').boundingBox();await page.mouse.move(canvasBox.x+30,canvasBox.y+100);await page.mouse.wheel(0,-90);await page.waitForFunction(()=>Number(document.querySelector('.workflow-editor-canvas').dataset.scale)>1);await page.getByRole('button',{name:'恢复 100%',exact:true}).click();
  const beforeFormat=await flow();await page.getByRole('button',{name:'一键整理',exact:true}).click();await page.getByRole('button',{name:'一键整理',exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('[data-flow-action=format]').disabled);await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});const formatted=await flow();assert.notDeepEqual(formatted.nodes.map(n=>n.position),beforeFormat.nodes.map(n=>n.position));assert.deepEqual(formatted.edges.map(({sourcePort,targetPort,...edge})=>edge),beforeFormat.edges.map(({sourcePort,targetPort,...edge})=>edge));
  evidence.processSingleExit=true;evidence.fourSidedPorts=true;evidence.editorZoom=true;evidence.autoFormat=true;

  await openEditor();await select('edge','return');await page.getByRole('button',{name:'删除连线',exact:true}).click();await assertGraphCounts(2,1);await page.getByRole('button',{name:'放弃',exact:true}).click();
  await openEditor();await page.getByRole('button',{name:'流程节点',exact:true}).click();await page.locator('#workflow-node-title').fill('临时节点');await keyboardConnect('b','node_1');await assertGraphCounts(3,3);await select('node','node_1');await page.getByRole('button',{name:'删除节点',exact:true}).click();await assertGraphCounts(2,2);
  await select('edge','return');await cell('edge:return').press('Delete');await assertGraphCounts(2,1);await page.getByRole('button',{name:'放弃',exact:true}).click();
  await openEditor();await select('node','a');await page.locator('#workflow-node-title').fill('');await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('.workflow-editor-error').filter({hasText:'请填写节点名称'}).waitFor();assert.equal(await page.locator('#workflow-node-title').inputValue(),'');await page.locator('#workflow-node-title').fill('整理与编写');await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});const retained=await flow();assert.equal(retained.edges[0].dependency,true);assert.equal(retained.edges[0].handoff,false);
  await page.goto(origin+'/workflows');await page.getByRole('button',{name:'新建工作流',exact:true}).click();await page.locator('.workflow-canvas-editor[data-ready=true]').waitFor();await settle();await page.locator('#workflow-name').fill('条件分支验收');
  await page.getByRole('button',{name:'条件节点',exact:true}).click();await page.locator('#workflow-node-title').fill('是否通过');
  const first=await cell('node_1').locator('polygon').first().boundingBox(),viewport=await page.locator('.workflow-editor-canvas').boundingBox();assert.ok(Math.abs(first.x+first.width/2-viewport.x-viewport.width/2)<1);assert.ok(Math.abs(first.y+first.height/2-viewport.y-viewport.height/2)<1);await assertDiamond('node_1');
  for(const title of ['交付','修改']){await page.getByRole('button',{name:'流程节点',exact:true}).click();await page.locator('#workflow-node-title').fill(title);const current=await cell('node_1').locator('polygon').first().boundingBox();assert.ok(Math.abs(current.x+current.width/2-first.x-first.width/2)<.5&&Math.abs(current.y+current.height/2-first.y-first.height/2)<.5);}
  for(const [target,condition] of [['node_2','通过'],['node_3','不通过']]){await connect('node_1',target);await page.locator('#workflow-edge-title').fill(condition);await prompt().fill('根据实际结果选择'+condition+'分支');}
  await assertDirectedArrows('.workflow-editor-canvas',['node_2','node_3'],{portAlignment:true});await page.getByRole('button',{name:'适应画布',exact:true}).click();await select('node','node_1');await page.screenshot({path:join(root,'condition-branches.png')});
  await page.getByRole('button',{name:'文本预览',exact:true}).click();assert.match(await page.getByLabel('完整工作流文本预览').textContent(),/分支条件：\n不通过/);await page.getByRole('button',{name:'返回画布',exact:true}).click();await page.getByRole('button',{name:'创建工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});
  const branchList=await cli(['workflows','list','--search','条件分支验收',...flags]);assert.equal(branchList.items.length,1);const branch=await cli(['workflows','get',branchList.items[0].id,...flags]);assert.equal(branch.nodes[0].type,'condition');assert.deepEqual(branch.edges.map(edge=>edge.condition),['通过','不通过']);
  await openDetails('条件分支验收');await page.locator('.workflow-detail-modal polygon').first().waitFor();await settle();await assertDirectedArrows('.workflow-detail-modal .diagram-graph',['node_2','node_3']);const overview=await page.locator('.workflow-detail-modal .x6-node').evaluateAll(nodes=>nodes.map(node=>{const box=node.querySelector('polygon,rect').getBoundingClientRect();return {x:box.x,y:box.y,width:box.width,height:box.height};}));assert.equal(overview.length,3);for(let i=0;i<overview.length;i++)for(let j=0;j<i;j++){const a=overview[i],b=overview[j];assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y,'saved positions must not overlap in the read-only overview');}await page.screenshot({path:join(root,'condition-detail.png')});await page.getByRole('button',{name:'关闭',exact:true}).last().click();
  const card=page.locator('.workflow-directory-card').filter({has:page.getByRole('button',{name:'编辑工作流：条件分支验收',exact:true})});await card.locator('.action-menu summary').click();await card.getByRole('menuitem',{name:'编辑',exact:true}).click();await page.locator('.workflow-canvas-editor[data-ready=true]').waitFor();await select('edge','link_2');assert.equal(await page.locator('#workflow-edge-title').inputValue(),'不通过');await page.getByRole('button',{name:'放弃',exact:true}).click();
  const created=await cli(['workflows','create','--file','-',...flags],{stdin:Readable.from([JSON.stringify({name:'CLI最简创建',nodes:[{title:'独立工作',description:'只有名称和说明'}],edges:[]})])});await page.reload();await page.getByRole('button',{name:'编辑工作流：CLI最简创建',exact:true}).waitFor();await cli(['workflows','delete',created.workflowTemplate.id,'--yes',...flags]);
  evidence.conditionBranches=true;evidence.previewReturn=true;evidence.stableInsertion=true;evidence.canvasDeletion=true;evidence.keyboardEditing=true;evidence.simpleProperties=true;evidence.appCliParity=true;evidence.graphSaved=true;evidence.freezePreserved=true;
  await openEditor();await select('edge','link_1');await page.getByRole('button',{name:'删除连线',exact:true}).click();await connect('a','b','top','bottom');await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});const portFlow=await flow();const portEdge=portFlow.edges.find(e=>e.source==='a'&&e.target==='b');assert.equal(portEdge.sourcePort,'top');assert.equal(portEdge.targetPort,'bottom');const cliPorts=await cli(['workflows','get',seeded.id,...flags]);assert.equal(cliPorts.edges.find(e=>e.source==='a'&&e.target==='b').sourcePort,'top');
  const invalid={name:'拒绝普通多出口',nodes:[{id:'a',title:'A'},{id:'b',title:'B'},{id:'c',title:'C'}],edges:[{source:'a',target:'b'},{source:'a',target:'c'}]};await assert.rejects(cli(['workflows','create','--file','-',...flags],{stdin:Readable.from([JSON.stringify(invalid)])}),/最多一条出口/);
  const bigNodes=Array.from({length:30},(_,index)=>({id:'n_'+index,title:'复杂流程 '+index,position:{x:index*190,y:0}})),bigEdges=bigNodes.slice(1).map((node,index)=>({source:bigNodes[index].id,target:node.id}));const big=(await cli(['workflows','create','--file','-',...flags],{stdin:Readable.from([JSON.stringify({name:'复杂流程缩放',nodes:bigNodes,edges:bigEdges})])})).workflowTemplate;await page.goto(origin+'/workflows');await openDetails('复杂流程缩放');await page.locator('.workflow-detail-modal .x6-node').last().waitFor();await page.getByRole('button',{name:'工作流恢复 100%',exact:true}).click();assert.equal(await page.locator('[data-workflow-scale]').textContent(),'100%');const readonlyBox=await page.locator('.workflow-detail-modal .diagram-viewport').boundingBox();await page.mouse.move(readonlyBox.x+30,readonlyBox.y+30);await page.mouse.wheel(0,-80);await page.waitForFunction(()=>Number(document.querySelector('[data-workflow-diagram-graph]').dataset.scale)>1);await page.getByRole('button',{name:'整理布局',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('[data-workflow-view=format]').disabled);await page.screenshot({path:join(root,'large-readonly-workflow.png')});await page.getByRole('button',{name:'关闭',exact:true}).last().click();assert.deepEqual((await cli(['workflows','get',big.id,...flags])).nodes.map(n=>n.position),bigNodes.map(n=>n.position),'read-only formatting never saves positions');evidence.readonlyZoom=true;evidence.portRoundTrip=true;evidence.cliBranchRejection=true;
  // Real dragging and persisted ports in all four directions: the arrow tip
  // must remain visible while its target connection circle is shown.
  const sides=[['top','bottom',400,60],['right','left',710,300],['bottom','top',400,540],['left','right',90,300]];
  const arrowFlow=(await api('/api/workflow-templates',{name:'箭头四向验收',nodes:[{id:'center',type:'condition',title:'选择方向',position:{x:400,y:300}},...sides.map(([id,,x,y])=>({id,title:id,position:{x,y}}))],edges:[]})).workflowTemplate;
  await resize(1320,820);await page.goto(origin+'/workflows');await page.getByRole('button',{name:'编辑工作流：箭头四向验收',exact:true}).click();await page.locator('.workflow-canvas-editor[data-ready=true]').waitFor();await settle();
  for(const [side,opposite] of sides)await connect('center',side,side,opposite);
  await assertDiamond('center');await assertDirectedArrows('.workflow-editor-canvas',sides.map(([side])=>side),{portAlignment:true});
  await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});
  const arrowSaved=await cli(['workflows','get',arrowFlow.id,...flags]);assert.deepEqual(arrowSaved.edges.map(edge=>[edge.sourcePort,edge.targetPort]),sides.map(([side,opposite])=>[side,opposite]));assert.equal(arrowSaved.nodes[0].type,'condition');assert.equal(arrowSaved.edges.some(edge=>'connectionPoint' in edge||'targetClearance' in edge),false,'visual arrow spacing is never persisted as domain data');
  for(const theme of ['light','dark'])for(const width of [1320,760]){
    await resize(width,820);await page.goto(origin+'/settings/appearance');await page.locator(`[name=theme][value=${theme}]`).check();await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await page.goto(origin+'/workflows');
    const arrowCard=page.locator('.workflow-directory-card').filter({has:page.getByRole('button',{name:'编辑工作流：箭头四向验收',exact:true})});
    await arrowCard.waitFor();const cardArrows=await arrowCard.locator('.flow-mini-link').evaluateAll(nodes=>nodes.map(node=>{const style=getComputedStyle(node,'::after');return {connected:node.dataset.connected,content:style.content,width:style.borderLeftWidth,kind:style.borderLeftStyle};}));
    assert.equal(cardArrows.filter(arrow=>arrow.connected==='true').length,1,'only the first adjacent pair has a real forward edge');for(const arrow of cardArrows)if(arrow.connected==='true'){assert.equal(arrow.content,'\"\"');assert.equal(arrow.width,'4px');assert.equal(arrow.kind,'solid');}else assert.equal(arrow.content,'none','do not draw arrows for unrelated neighboring labels');
    await page.getByRole('button',{name:'编辑工作流：箭头四向验收',exact:true}).click();await page.locator('.workflow-canvas-editor[data-ready=true]').waitFor();await settle();await assertDiamond('center');
    for(const [side] of sides)await cell(side).hover();
    await assertDirectedArrows('.workflow-editor-canvas',sides.map(([side])=>side),{portAlignment:true});await page.screenshot({path:join(root,`arrows-editor-${theme}-${width}.png`)});await page.getByRole('button',{name:'放弃',exact:true}).click();
    await openDetails('箭头四向验收');await page.locator('.workflow-detail-modal .diagram-graph[data-ready=true]').waitFor();await settle();await assertDirectedArrows('.workflow-detail-modal .diagram-graph',sides.map(([side])=>side));await page.screenshot({path:join(root,`arrows-readonly-${theme}-${width}.png`)});await page.getByRole('button',{name:'关闭',exact:true}).last().click();
  }
  evidence.diamondRoundTrip=true;evidence.arrowFourDirections=true;evidence.cardDirections=true;
  console.log('PASS diamond conversion and four-direction arrows through drag, save, reload and read-only views');

  const portCases=[['a','b','right','left'],['a','b','left','right'],['a','b','top','bottom'],['a','b','bottom','top'],['b','a','right','right'],['b','a','left','left'],['b','a','top','top'],['b','a','bottom','bottom']];
  const pinnedInput={name:'端口位置验收',nodes:[{id:'a',title:'流程起点',position:{x:40,y:150}},{id:'b',type:'condition',title:'菱形起点',position:{x:350,y:150}}],edges:[]};
  const pinned=(await api('/api/workflow-templates',pinnedInput)).workflowTemplate;
  async function openPinned(){await page.goto(origin+'/workflows');await page.getByRole('button',{name:'编辑工作流：端口位置验收',exact:true}).click();await page.locator('.workflow-canvas-editor[data-ready=true]').waitFor();await settle();}
  await resize(1320,820);
  for(const [index,[source,target,sourcePort,targetPort]] of portCases.entries()){
    await api('/api/workflow-templates/'+pinned.id,pinnedInput,'PUT');await openPinned();await connect(source,target,sourcePort,targetPort,true,index%2?3:0);await assertPortEndpoints(source,target,sourcePort,targetPort,index%2?'edge-hit':'center-hit');
    await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});const saved=await cli(['workflows','get',pinned.id,...flags]);assert.equal(saved.edges[0].sourcePort,sourcePort);assert.equal(saved.edges[0].targetPort,targetPort);
    await openPinned();await assertPortEndpoints(source,target,sourcePort,targetPort,'reopen');
    const node=await cell(target).boundingBox();await page.mouse.move(node.x+node.width/2,node.y+node.height/2);await page.mouse.down();await page.mouse.move(node.x+node.width/2+48,node.y+node.height/2+60,{steps:12});await page.mouse.up();await assertPortEndpoints(source,target,sourcePort,targetPort,'move-target');
    await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});const moved=await cli(['workflows','get',pinned.id,...flags]);assert.notDeepEqual(moved.nodes.find(n=>n.id===target).position,saved.nodes.find(n=>n.id===target).position);assert.equal(moved.edges[0].sourcePort,sourcePort);assert.equal(moved.edges[0].targetPort,targetPort);
  }
  console.log('PASS manually selected port centers and rims, reverse routes, diamonds, node movement and saved port identities');

  // A real drag often snaps to another port of the target node before reaching
  // the intended one. The release point decides the port, focus returns to the
  // canvas and Delete removes the new edge rather than the source node.
  await api('/api/workflow-templates/'+pinned.id,pinnedInput,'PUT');await openPinned();
  const portCenter=async(id,side)=>{const box=await port(id,side).boundingBox();return {x:box.x+box.width/2,y:box.y+box.height/2};};
  const detourFrom=await portCenter('a','right'),detourVia=await portCenter('b','top'),detourTo=await portCenter('b','left');
  await cell('a').hover();await page.mouse.move(detourFrom.x,detourFrom.y);await page.mouse.down();
  await page.mouse.move(detourVia.x,detourVia.y-8,{steps:12});
  const snapped=await page.locator('.workflow-editor-canvas .x6-highlight-stroke').count();console.log(`DETOUR snapped highlights near b.top: ${snapped}`);assert.ok(snapped>0,'the drag first snaps to the passing port');
  await page.mouse.move(detourTo.x,detourTo.y);await page.mouse.up();
  await page.waitForFunction(()=>document.querySelectorAll('.workflow-editor-canvas [data-cell-id^="edge:"]').length===1);
  const detour=await page.evaluate(()=>{const node=document.querySelector('.workflow-editor-canvas [data-cell-id="a"]');return {active:document.activeElement?.classList.contains('workflow-editor-canvas')?'canvas':document.activeElement?.getAttribute('data-cell-id')||document.activeElement?.tagName,outline:getComputedStyle(node).outlineStyle,error:document.querySelector('.workflow-editor-error').textContent};});
  console.log('DETOUR released on b.left',JSON.stringify(detour));
  assert.equal(detour.active,'canvas','connecting returns focus to the canvas');assert.equal(detour.outline,'none','the source node keeps no pointer focus ring');assert.equal(detour.error,'');
  await page.keyboard.press('Delete');assert.equal(await edgeCount(),0,'Delete removes the newly selected edge');assert.equal(await cell('a').count(),1,'Delete keeps the source node');
  await page.mouse.move(detourFrom.x,detourFrom.y);await page.mouse.down();await page.mouse.move(detourVia.x,detourVia.y-8,{steps:12});await page.mouse.move(detourTo.x,detourTo.y);await page.mouse.up();
  await page.waitForFunction(()=>document.querySelectorAll('.workflow-editor-canvas [data-cell-id^="edge:"]').length===1);
  // Duplicate links stay rejected by the editor's own rule after X6 allowMulti is relaxed.
  await connect('b','a','top','top');const duplicateFrom=await portCenter('b','bottom'),duplicateTo=await portCenter('a','bottom');
  await page.mouse.move(duplicateFrom.x,duplicateFrom.y);await page.mouse.down();await page.mouse.move(duplicateTo.x,duplicateTo.y,{steps:18});await page.mouse.up();await page.waitForTimeout(300);
  console.log(`DUPLICATE b→a through other ports keeps ${await edgeCount()} edges`);assert.equal(await edgeCount(),2,'a second b→a link is rejected');
  await page.getByRole('button',{name:'保存工作流',exact:true}).click();await page.locator('#workflow-form').waitFor({state:'detached'});
  const detourSaved=(await cli(['workflows','get',pinned.id,...flags])).edges;console.log('DETOUR saved edges',JSON.stringify(detourSaved.map(({source,target,sourcePort,targetPort})=>({source,target,sourcePort,targetPort}))));
  assert.deepEqual(detourSaved.map(({source,target,sourcePort,targetPort})=>({source,target,sourcePort,targetPort})),[{source:'a',target:'b',sourcePort:'right',targetPort:'left'},{source:'b',target:'a',sourcePort:'top',targetPort:'top'}]);
  evidence.detourConnection={snapped,focus:detour.active,outline:detour.outline,saved:detourSaved.length};
  console.log('PASS release port wins after snapping past another port; focus, Delete and duplicate rejection stay on the edited edges');

  if(real){
    const marker='WF_EDGE_'+randomBytes(12).toString('hex'),goalProof='GOAL_FILE_'+randomBytes(12).toString('hex'),nodeProof='NODE_FILE_'+randomBytes(12).toString('hex');
    const worker=(await api('/api/agents',{name:'画布真实验收员工',kind:'business',systemPrompt:'只完成当前节点要求，在任务工作目录创建实际文件；完成后 handoff 交给经理。',runtime:{profileId,extensionSelection:{pluginIds:[],mcpIds:[]}}})).agent;
    // Long chat text must be read from its file, then recalled from the same native session.
    const chatProof='CHAT_FILE_'+randomBytes(12).toString('hex');
    const chatAgent=(await api('/api/agents',{name:'提示词资料真实验收员工',systemPrompt:'遵循沟通入口，按要求读取资料并准确回答；不要修改文件。',runtime:{profileId,extensionSelection:{pluginIds:[],mcpIds:[]}}})).agent;
    const chat=(await api('/api/communications',{kind:'agent',targetId:chatAgent.id})).conversation;
    const settleChat=async expected=>{const start=Date.now();while(Date.now()-start<180000){const value=await api('/api/communications/'+chat.id);if(value.deliveries.some(item=>item.status==='failed'))throw Error(value.deliveries.find(item=>item.status==='failed').error);if(value.deliveries.length===expected&&value.deliveries.every(item=>item.status==='done'))return value;await new Promise(resolve=>setTimeout(resolve,1000));}throw Error('Long chat input timeout');};
    await api('/api/communications/'+chat.id+'/messages',{content:'背景资料。\n'.repeat(900)+'资料末尾的校验码是 '+chatProof+'。请读取并原样回复此校验码，不调用其他历史工具。',clientRequestId:randomBytes(12).toString('hex')});
    const firstChat=await settleChat(1);assert.ok(firstChat.messages.filter(item=>item.sender.type==='agent').at(-1).content.includes(chatProof));
    await api('/api/communications/'+chat.id+'/messages',{content:'只复述上一轮校验码，不重新读取文件，不使用工具。',clientRequestId:randomBytes(12).toString('hex')});
    const secondChat=await settleChat(2);assert.ok(secondChat.messages.filter(item=>item.sender.type==='agent').at(-1).content.includes(chatProof));
    const chatConsole=await api('/api/communications/'+chat.id+'/console?agentId='+chatAgent.id);assert.equal(new Set(chatConsole.traces.map(trace=>trace.providerSessionId)).size,1);assert.equal(chatConsole.traces[1].sessionMode,'resume');
    const firstInput=(await api('/api/communications/'+chat.id+'/traces/'+chatConsole.traces[0].id+'/prompt')).prompt.text;
    const nextInput=(await api('/api/communications/'+chat.id+'/traces/'+chatConsole.traces[1].id+'/prompt')).prompt.text;
    assert.match(firstInput,/contentRef/);assert.ok(!firstInput.includes(chatProof));assert.ok(!nextInput.includes(chatProof));
    evidence.longChatFileRead=true;evidence.nativeRecallWithoutReplay=true;
    const manager=(await api('/api/agents',{name:'画布真实验收经理',kind:'business',systemPrompt:'先真实读取本轮冻结工作流文件，遵循节点和连线说明。从 first 开始，每次只派一个节点给画布真实验收员工；第一轮 instruction 必须逐字包含工作流连线说明中的随机标记。条件节点完成后根据实际判断只选择满足条件的一条分支，不要求执行所有分支。所选路径完成后 managerDecision.nextNodeId=null,nextAgentId=null 提交人类验收，不自行写业务文件。',runtime:{profileId,extensionSelection:{pluginIds:[],mcpIds:[]}}})).agent;
    const realFlow=(await api('/api/workflow-templates',{name:'文件化工作流真实验收',nodes:[{id:'first',title:'写入文件',description:'按经理交接指令把随机标记写入 proof.txt。\n'+'背景说明，不改变交付要求。\n'.repeat(400)+'节点独有校验码 '+nodeProof+'，另将此码写入 node-proof.txt。'},{id:'judge',type:'condition',title:'标记是否一致',description:'读取 proof.txt，核对经理提供的交接标记，把标记原文与核对结果一起写入 review.txt，明确给经理判断与证据。'},{id:'success',title:'记录成功',description:'仅在判断标记一致时，创建 success.txt 记录成功。'},{id:'failure',title:'记录异常',description:'仅在判断不一致或文件缺失时，创建 failure.txt 记录异常。'}],edges:[{source:'first',target:'judge',description:`随机标记为 ${marker}。第一个节点必须将此标记写入 proof.txt，判断节点读取核对并写入 review.txt。`},{source:'judge',target:'success',condition:'proof.txt存在且内容与随机标记完全一致'},{source:'judge',target:'failure',condition:'proof.txt缺失或标记不一致'}]})).workflowTemplate;
    const launched=await cli(['tasks','create','--workflow',realFlow.name,'--file','-','--start',...flags],{stdin:Readable.from([JSON.stringify({managerAgentId:manager.id,title:'CLI流程图转描述真实模型验收',objective:'根据冻结工作流完成所选分支，交付真实文件。\n'+'任务背景，不增加流程节点。\n'.repeat(400)+'任务目标独有校验码 '+goalProof+'，交给 first 节点员工另写入 goal-proof.txt。',memberAgentIds:[manager.id,worker.id]})])});
    const realTask=launched.task,run=launched.run;await page.goto(origin+'/runs/'+run.id);
    const wait=async (fn,selectedRunId=run.id)=>{const start=Date.now();let last=0;while(Date.now()-start<600000){const w=await api('/api/runs/'+selectedRunId+'/workspace');if(w.run.status==='failed')throw Error(w.run.failure?.message||'Real task failed');if(await fn(w))return w;if(Date.now()-last>30000){console.log('WAIT real workflow task');last=Date.now();}await new Promise(r=>setTimeout(r,1000));}throw Error('Real workflow task timeout');};
    const complete=await wait(w=>w.run.status==='awaiting_acceptance');
    assert.equal(complete.run.manager.sourceAgentId,manager.id);assert.equal(complete.run.manager.kind,'business');evidence.businessEmployeeManager=true;
    assert.match(await readFile(join(complete.run.task.workspacePath,'proof.txt'),'utf8'),new RegExp(marker));assert.match(await readFile(join(complete.run.task.workspacePath,'review.txt'),'utf8'),new RegExp(marker));
    assert.match(await readFile(join(complete.run.task.workspacePath,'goal-proof.txt'),'utf8'),new RegExp(goalProof));assert.match(await readFile(join(complete.run.task.workspacePath,'node-proof.txt'),'utf8'),new RegExp(nodeProof));evidence.longGoalAndNodeFileRead=true;
    assert.match(await readFile(join(complete.run.task.workspacePath,'success.txt'),'utf8'),/./);await assert.rejects(readFile(join(complete.run.task.workspacePath,'failure.txt')),{code:'ENOENT'});
    const managerTraces=complete.traces.filter(t=>t.agentId===complete.run.manager.id);assert.ok(managerTraces.length>=2);
    for(const trace of managerTraces){const dir=join(root,'work','records','runs',run.id,'traces',trace.id),prompt=JSON.parse(await readFile(join(dir,'prompt-snapshot.json'),'utf8'));const text=prompt.prompt?.text;assert.equal(typeof text,'string');assert.match(text,/workflow\.md/);assert.ok(!text.split('[本轮输入]')[0].includes(marker));if(trace===managerTraces[0])assert.ok(!text.includes(marker));assert.match(await readFile(join(dir,'workflow.md'),'utf8'),new RegExp(marker));}
    const stablePaths=await Promise.all(managerTraces.map(async trace=>{const snapshot=JSON.parse(await readFile(join(root,'work','records','runs',run.id,'traces',trace.id,'prompt-snapshot.json'),'utf8'));return snapshot.prompt.text.match(/本轮冻结工作流文件：([^\n]+)/)[1];}));assert.equal(new Set(stablePaths).size,1);evidence.stableWorkflowReference=true;
    await page.goto(origin+'/runs/'+run.id);await page.locator('[data-open-completion-confirm]').click();await page.locator('#ack-completion').check();await page.locator('#confirm-completion').click();await wait(w=>w.run.status==='completed');
    const solo=(await api('/api/agents',{name:'自动化单人协调员工',systemPrompt:'本次你是唯一员工且被选为经理。亲自用工具在任务工作目录创建 automation-proof.txt，正文写 AUTOMATION_MANAGER_VERIFIED。文件实际写入并核对后，返回 summary 和 managerDecision:{nextNodeId:null,nextAgentId:null} 提交交付，不向人类提问。不要只描述计划，不派给不存在的员工。',runtime:{profileId,extensionSelection:{pluginIds:[],mcpIds:[]}}})).agent;
    const auto=(await cli(['automations','create','--file','-',...flags],{stdin:Readable.from([JSON.stringify({title:'业务员工单人自动化真实验收',objective:'生成 automation-proof.txt，正文 AUTOMATION_MANAGER_VERIFIED；完成后提交交付。',memberAgentIds:[solo.id],managerAgentId:solo.id,cron:'0 0 * * *',enabled:false})])})).automation;
    const {trigger:triggered}=await cli(['automations','trigger',auto.id,...flags]);const automatic=await wait(w=>w.run.status==='awaiting_acceptance',triggered.runId);
    assert.equal(automatic.run.manager.sourceAgentId,solo.id);assert.equal(automatic.run.manager.kind,'business');assert.ok(!automatic.run.participants.some(p=>p.type==='human'));
    assert.match(await readFile(join(automatic.run.task.workspacePath,'automation-proof.txt'),'utf8'),/AUTOMATION_MANAGER_VERIFIED/);
    await page.goto(origin+'/runs/'+triggered.runId);await page.locator('[data-open-completion-confirm]').click();await page.locator('#ack-completion').check();await page.locator('#confirm-completion').click();await wait(w=>w.run.status==='completed',triggered.runId);
    evidence.realAutomationManager=true;evidence.realSoloManagerContributes=true;evidence.automationRunId=triggered.runId;
    evidence.realBranchSelected=true;evidence.realWorkflowFileRead=true;evidence.realTaskCompleted=true;evidence.realCliExecution=true;evidence.runId=run.id;
  }
  assert.deepEqual(errors,[]);evidence.status='passed';console.log(JSON.stringify(evidence));
}catch(error){evidence.window=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(win=>({url:new URL(win.webContents.getURL()).pathname,size:win.getContentSize(),minimized:win.isMinimized(),maximized:win.isMaximized()}))).catch(()=>[]);evidence.status='failed';evidence.error=error.message;const failedPage=(await app.windows())[0];if(failedPage)await failedPage.screenshot({path:join(root,'failure.png')}).catch(()=>{});throw error;}finally{await writeFile(join(root,'evidence.json'),JSON.stringify(evidence,null,2));const cleanupTimer=setTimeout(()=>app.process()?.kill('SIGKILL'),10000);try{await app.close();}finally{clearTimeout(cleanupTimer);}}
