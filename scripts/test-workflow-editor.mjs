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
  page.setDefaultTimeout(9000);
  const action=name=>page.locator('[data-act="'+name+'"]');
  const field=name=>page.locator('[data-field="'+name+'"]');
  const pick=id=>page.locator('[data-pick="'+id+'"]').click();
  const save=()=>page.getByRole('button',{name:'保存工作流',exact:true}).click();
  const task=(await api('/api/tasks',{managerAgentId:'system_project_manager',title:'冻结工作流',objective:'仅保存，不启动',memberAgentIds:members,workflowTemplateId:seeded.id})).task;
  await resize(1320,820);await openEditor();
  await page.locator('.wf-map .x6-node').first().waitFor();
  await field('title').fill('');await save();
  await page.locator('.workflow-editor-error').filter({hasText:'请填写节点名称'}).waitFor();
  await field('title').fill('整理内容');
  await action('add').click();await field('title').fill('归档');
  await pick('a');await action('link').click();await action('link').click();
  await save();await page.locator('.workflow-editor-error').filter({hasText:'默认出口'}).waitFor();
  assert.equal((await flow()).edges.length,0);
  await field('condition').first().fill('需核查');
  await field('condition').last().fill('直接归档');
  await pick('b');await action('link').click();await field('condition').fill('返工');
  await action('link').click();await field('condition').last().fill('通过');
  await pick('a');
  await page.waitForFunction(()=>document.querySelectorAll('.wf-map .x6-edge').length===4);
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.wf-map .x6-node').count(),3);
  await page.screenshot({path:join(root,'editor.png')});
  await page.locator('[data-flow-action=preview]').click();
  assert.match(await page.locator('.wf-center pre').textContent(),/返工/);
  await page.locator('[data-flow-action=preview]').click();
  await save();await page.locator('#workflow-form').waitFor({state:'detached'});
  const saved=await flow();
  assert.deepEqual((await api('/api/tasks/'+task.id)).task.workflowSnapshot,task.workflowSnapshot);
  assert.equal(saved.edges.length,4);assert.equal(saved.nodes[0].staffingGuidance,'保留人员要求');
  assert.deepEqual(saved.nodes[0].artifactPaths,['reports/a/']);
  assert.deepEqual(saved.edges.map(e=>e.condition),['需核查','直接归档','返工','通过']);
  await openDetails(seeded.name);await page.locator('.diagram-graph .x6-node').first().waitFor();
  await page.keyboard.press('Escape');
  await resize(900,760);await openEditor();
  await page.locator('button[data-pane="1"]').click();
  await page.locator('.wf-map .x6-node').first().waitFor();
  await page.waitForFunction(()=>{
    const box=document.querySelector('.wf-map').getBoundingClientRect();
    const nodes=[...document.querySelectorAll('.wf-map .x6-node')];
    return nodes.length===3&&nodes.every(node=>{
      const r=node.getBoundingClientRect();
      return r.width>30&&r.left>=box.left&&r.top>=box.top&&r.right<=box.right&&r.bottom<=box.bottom;
    });
  });
  await page.screenshot({path:join(root,'narrow.png')});
  await page.locator('button[data-pane="2"]').click();
  await action('unlink').first().click();assert.equal(await field('target').count(),1);
  await page.getByRole('button',{name:'放弃',exact:true}).click();
  assert.deepEqual(await flow(),saved);
  console.log('PASS App edits, validation, CLI round trip, graph, narrow viewport and discard');
  await page.goto(origin+'/workflows');
  await page.getByRole('button',{name:'新建工作流',exact:true}).click();
  await page.locator('#workflow-name').fill('空态测试');
  await page.getByRole('button',{name:'创建工作流',exact:true}).click();
  await page.locator('.workflow-editor-error').filter({hasText:'请添加至少一个节点'}).waitFor();
  await action('add').focus();
  await page.keyboard.press('Enter');
  assert.equal(await field('title').count(),1);
  await page.getByRole('button',{name:'放弃',exact:true}).click();
  const titles=['需求确认','开发实现','交互走查','集成测试','安全审查','交付评审','发布确认','上线归档'];
  const graphInput={name:'产品迭代与发布',description:'按变更范围选择验证路径，评审和发布确认均可退回修改。',
    nodes:titles.map((title,i)=>({id:'step_'+i,title})),
    edges:[[0,1],[1,2,'界面改动'],[1,3,'接口改动'],[1,4,'涉及安全'],[2,5],[3,5],[4,5],[5,6,'通过'],[5,1,'需修改'],[6,7,'确认发布'],[6,0,'范围变化']]
      .map(([source,target,condition])=>({source:'step_'+source,target:'step_'+target,condition:condition||''}))};
  const {workflowTemplate:complex}=await cli(['workflows','create','--file','-',...flags],{stdin:Readable.from([JSON.stringify(graphInput)])});
  assert.equal(complex.nodes.length,8);
  await resize(1400,920);await page.goto(origin+'/workflows');
  await page.locator('[data-edit-workflow="'+complex.id+'"]').first().click();
  await pick('step_1');
  await page.waitForFunction(()=>document.querySelectorAll('.wf-map .x6-edge').length===11);
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.wf-map .x6-edge [stroke-dasharray="6 5"]').count(),2);
  assert.equal(await field('target').count(),3);
  const branches=await page.locator('.wf-map .x6-node').evaluateAll(nodes=>nodes.filter(n=>['step_2','step_3','step_4'].includes(n.dataset.cellId)).map(n=>n.getBoundingClientRect()));
  assert.equal(branches.length,3);
  assert.equal(new Set(branches.map(r=>Math.round(r.y))).size,1);
  assert.equal(new Set(branches.map(r=>Math.round(r.x))).size,3);
  await page.screenshot({path:join(root,'complex.png')});
  async function checkExitCards(){
    const cards=await page.locator('.wf-panel fieldset[data-link]').evaluateAll(groups=>groups.map(group=>{
      const box=group.getBoundingClientRect(),title=group.querySelector('legend').getBoundingClientRect();
      const label=group.querySelector('label').getBoundingClientRect();
      return {inset:title.top-box.top, gap:label.top-title.bottom,overflow:group.scrollWidth-group.clientWidth};
    }));
    assert.equal(cards.length,3);
    for(const card of cards){
      assert.ok(card.inset>=8 && card.gap>=6 && card.overflow<=1, JSON.stringify(card));
    }
  }
  await checkExitCards();
  await page.locator('.wf-panel fieldset').first().screenshot({path:join(root,'exit.png')});
  await resize(900,760);
  await page.locator('button[data-pane="2"]').click();
  await field('condition').first().fill('核查通过'.repeat(500));
  await field('condition').last().fill('');
  await checkExitCards();
  await resize(1400,920);
  await checkExitCards();
  await field('condition').first().fill('界面改动');
  await field('condition').last().fill('涉及安全');

  await page.getByRole('button',{name:'放弃',exact:true}).click();
  await page.goto(origin+'/tasks');
  await page.locator('[data-action="new-task"]:visible').first().click();
  await page.locator('#task-workflow').selectOption(complex.id);
  await page.locator('#task-flow-preview .x6-node').first().waitFor();
  assert.equal(await page.locator('#task-flow-preview .x6-node').count(),8);
  await page.locator('#task-workflow').selectOption('');
  assert.equal(await page.locator('#task-flow-preview .x6-node').count(),0);
  await page.keyboard.press('Escape');
  await cli(['workflows','update',complex.id,'--file','-',...flags],{stdin:Readable.from([JSON.stringify({...graphInput,name:'复核流程'})])});
  await page.goto(origin+'/workflows');
  await page.getByRole('button',{name:'编辑工作流：复核流程',exact:true}).waitFor();
  await cli(['workflows','delete',complex.id,'--yes',...flags]);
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
