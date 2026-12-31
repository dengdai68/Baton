// With --real this invokes the chosen Claude Code, Codex or DeepSeek Runtime. The default scenario
// builds immutable history through Store commands and runs the same Electron/HTTP checks.
import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { createDaemonService, daemonLabel } from '../apps/electron/daemon-service.mjs';
import { desktopStoragePaths } from '../apps/electron/runtime-paths.mjs';
import { createAuth } from '../server/auth.mjs';
import { initializeWorkspaceGit } from '../server/workspace-git.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { promptSnapshot } from '../server/runtime/local-cli.mjs';
import { writeStorageLocation } from '../server/storage-layout.mjs';
import { createStore } from '../server/store.mjs';

const real = process.argv.includes('--real');
const provider = process.env.BATON_TRACE_PROVIDER || 'claude-code';
assert(['claude-code','codex','dsh'].includes(provider), 'Unknown Runtime for this acceptance');
const bundle = process.env.BATON_TRACE_LANES_APP;
const execute = promisify(execFile);

function createTeam(store) {
  const profileId = store.listRuntimeProfiles().find(p => p.provider === provider).id;
  const employee = (name, systemPrompt, kind = 'business') => store.createAgent({
    name, kind, systemPrompt, runtime: { profileId },
  });
  const manager = employee('验收经理', '将 check 节点派给唯一负责文件的员工，收到该员工交接后直接提交人类验收，不再派工。', 'manager');
  const worker = employee('记录员', '使用文件工具在当前任务工作目录创建 trace-check.txt，写一行 BATON_TRACE_OK。完成后向经理交接并明确给出文件名。');
  const memberIds = [manager.id, worker.id];
  if (!real) {
    for (let index = 1; index <= 21; index++) memberIds.push(employee('成员 ' + index, '协作记录界面验证。').id);
  }
  const workflow = store.createWorkflowTemplate({ name: '单项交付', nodes: [{ id: 'check', title: '写入验证文件', deliverable: 'trace-check.txt', artifactPaths: ['trace-check.txt'] }] });
  return { manager, worker, task: store.createTask({ title: 'Baton Trace 验收', objective: '经理将 check 节点派给记录员，由记录员创建 trace-check.txt，内容为 BATON_TRACE_OK，再由经理提交人类验收。', managerAgentId: manager.id, memberAgentIds: memberIds, workflowTemplateId: workflow.id }) };
}

async function seedHistory(store, team, storage) {
  const { worker, task } = team;
  const run = store.createRun(task.id);
  const manager=run.manager;
  const actor = employee => ({ type: 'agent', id: employee.id, name: employee.name });
  const files = createRunFiles({ root: storage.BATON_RUN_FILES_ROOT });
  const trace = store.createTrace(run.id, { agentId: manager.id, workflowNodeId: 'check', type: 'manager' });
  store.attachTracePrompt(trace.id,await files.writePromptSnapshot(run.id,trace.id,promptSnapshot({systemPrompt:'Isolated test',prompt:'Fixture execution input'})));
  const assignment = store.addMessage({ runId: run.id, sender: actor(manager), recipientAgentId: worker.id, traceId: trace.id, kind: 'handoff', content: '<mention:' + worker.id + '/> 请创建验收文件。' });
  const delivery = store.enqueueDispatch(run.id, { recipientAgentId: worker.id, workflowNodeId: 'check', purpose: 'node', sourceMessageId: assignment.id, messageIds: [assignment.id] });
  store.completeTrace(trace.id);
  store.claimDispatch(run.id);
  const origin = store.createTrace(run.id, { agentId: worker.id, workflowNodeId: 'check', type: 'node' });
  store.attachDispatchTrace(delivery.id, origin.id);
  await mkdir(run.workspacePath, { recursive: true });
  await initializeWorkspaceGit(run.workspacePath);
  const before = await files.snapshotWorkspace(run.workspacePath);
  const source = join(storage.dataRoot,'source-repo');
  await mkdir(source);
  await execute('git',['-C',source,'init']);
  await writeFile(join(source,'untouched.txt'),'baseline');
  await writeFile(join(source,'edited.txt'),'baseline');
  await execute('git',['-C',source,'add','untouched.txt','edited.txt']);
  await execute('git',['-C',source,'-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@localhost','-c','commit.gpgsign=false','commit','-m','fixture']);
  await execute('git',['-C',run.workspacePath,'clone',source,'checkout']);
  await writeFile(join(run.workspacePath,'checkout','created.txt'),'new');
  await writeFile(join(run.workspacePath,'checkout','edited.txt'),'modified');
  await writeFile(join(run.workspacePath, 'trace-check.txt'), 'BATON_TRACE_OK\n');
  for (const dir of ['venv','custom-python']) {
    await mkdir(join(run.workspacePath,dir));
    await writeFile(join(run.workspacePath,dir,'pyvenv.cfg'),'home = test');
    await writeFile(join(run.workspacePath,dir,'dependency.py'),'# dependency');
  }
  const { artifacts, after } = await files.captureWorkspaceChanges({ runId: run.id, traceId: origin.id, workspacePath: run.workspacePath, before });
  assert.deepEqual(artifacts.map(a=>a.name),['checkout/created.txt','checkout/edited.txt','checkout/untouched.txt','trace-check.txt']);
  store.acceptNodeResult(run.id, 'check', origin.id, { summary: '已创建验收文件。' }, artifacts);
  store.acceptNodeResult(run.id, 'check', origin.id, {}, [{name:'historical/venv/library.py',storagePath:'test/old',bytes:3,sha256:'abc'}]);
  await writeFile(join(run.workspacePath, 'trace-check.txt'), 'BATON_TRACE_OK\nsecond version\n');
  const revision = store.createTrace(run.id, { agentId:worker.id,workflowNodeId:'check',type:'node' });
  const second = await files.captureWorkspaceChanges({runId:run.id,traceId:revision.id,workspacePath:run.workspacePath,before:after});
  store.acceptNodeResult(run.id,'check',revision.id,{summary:'更新快照'},second.artifacts);
  await mkdir(join(run.workspacePath,'work','.tools'), {recursive:true});
  await writeFile(join(run.workspacePath,'work','.tools','binary.txt'),'hidden');
  store.acceptNodeResult(run.id,'check',revision.id,{},[{name:'work/.tools/binary.txt',storagePath:'test/hidden',bytes:6,sha256:'abc'}]);
  store.completeTrace(revision.id);
  store.completeTrace(origin.id);
  store.completeDispatch(delivery.id);
  // Exercise typing and paging with real Store facts. A question mark in an
  // ordinary handoff is intentionally retained as a handoff.
  for (let index = 1; index <= 110; index++) store.addMessage({runId:run.id,sender:actor(worker),recipientAgentId:manager.id,kind:'handoff',traceId:origin.id,content:'交付历史 '+index+'，需要复查吗？'});
  store.requestHumanAcceptance(run.id, { traceId: trace.id, summary: '记录已交付，请验收。' });
  return run;
}

function seedPendingQuestions(store, team) {
  const other=store.listAgents().find(employee=>employee.name==='成员 1');
  const task=store.createTask({title:'同时待答的两个问题',objective:'确认两项输入',managerAgentId:team.manager.id,memberAgentIds:[team.manager.id,team.worker.id,other.id],workflowTemplateId:team.task.workflowTemplateId});
  const run=store.createRun(task.id), node=task.workflowSnapshot.nodes[0].id;
  store.updateRun(run.id,{status:'running'});store.setTaskStatus(task.id,'running');
  const members=[team.worker,other];
  const deliveries=members.map(member=>store.enqueueDispatch(run.id,{recipientAgentId:member.id,workflowNodeId:node,purpose:'node',messageIds:[]}));
  for(const delivery of deliveries)assert.equal(store.claimDispatch(run.id).id,delivery.id);
  const questions=deliveries.map((delivery,i)=>store.askQuestion(delivery.id,{audience:'human',question:'请确认第 '+(i+1)+' 项',questionType:'scope',routingReason:'需要确认输入',consideredMemberIds:[members[i].id]},null));
  return {runId:run.id,questions};
}

// Both assignments arrive before either employee starts. The manager's
// dispatches and one worker's handoff are recorded after their Trace ends.
async function seedArrowGeometry(store, team) {
  const other=store.listAgents().find(agent=>agent.name==='成员 1');
  const {worker}=team;
  const task=store.createTask({title:'并行派工与回箭头',objective:'逐条检查执行和交接',managerAgentId:team.manager.id,
    memberAgentIds:[team.manager.id,worker.id,other.id],workflowTemplateId:team.task.workflowTemplateId});
  const run=store.createRun(task.id), manager=run.manager, workflowNodeId=task.workflowSnapshot.nodes[0].id;
  const start=(member,type)=>store.createTrace(run.id,{agentId:member.id,workflowNodeId,type});
  const send=(from,to,trace,content)=>store.addMessage({runId:run.id,sender:{type:'agent',id:from.id,name:from.name},
    recipientAgentId:to.id,workflowNodeId,traceId:trace.id,kind:'handoff',content});
  const supervisor=start(manager,'manager');
  store.completeTrace(supervisor.id);
  const jobs=[worker,other].map(member=>{
    const request=send(manager,member,supervisor,'<mention:'+member.id+'/> 请完成任务');
    const delivery=store.enqueueDispatch(run.id,{recipientAgentId:member.id,workflowNodeId,purpose:'node',
      messageIds:[request.id],sourceMessageId:request.id});
    assert.equal(store.claimDispatch(run.id).id,delivery.id);
    return {member,delivery,request};
  });
  for(const job of jobs){
    job.trace=start(job.member,'node');store.attachDispatchTrace(job.delivery.id,job.trace.id);
  }
  const interrupted = jobs[0];
  for (let attempt = 0; attempt < 3; attempt++) {
    await delay(3);
    store.completeTrace(interrupted.trace.id,{status:'failed',error:'temporary interruption'});
    store.retryDispatch(interrupted.delivery.id,'retry',0);
    await delay(3);
    assert.equal(store.claimDispatch(run.id).id,interrupted.delivery.id);
    interrupted.trace=start(worker,'node');
    store.attachDispatchTrace(interrupted.delivery.id,interrupted.trace.id);
  }
  for(const job of jobs){
    store.completeTrace(job.trace.id);store.completeDispatch(job.delivery.id);
    job.handoff=send(job.member,manager,job.trace,'已完成 '+job.member.name+' 的任务');
  }
  const review=start(manager,'manager');
  store.completeTrace(review.id);store.requestHumanAcceptance(run.id,{traceId:review.id,summary:'已收到两项交付。'});
  return {runId:run.id,humanId:run.participants.find(member=>member.type==='human').id,managerId:manager.id,
    jobs:jobs.map(job=>({memberId:job.member.id,request:'message:'+job.request.id,handoff:'message:'+job.handoff.id}))};
}

async function checkArrowGeometry(page, origin, fixture) {
  await page.goto(origin+'/runs/'+fixture.runId);
  await page.locator('[data-collaboration-record]').first().waitFor();
  assert.equal(await page.locator('[data-open-message-lane]').count(),0,'records have no per-message locate action');
  const tabs=page.locator('.workspace-toolbar [role=tablist]');
  assert.deepEqual(await tabs.getByRole('tab').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label'))), ['记录','泳道','文件']);
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['', '', '']);
  const records=page.getByRole('tab',{name:'记录',exact:true});
  await records.focus();
  const left=(await tabs.boundingBox()).x;
  await records.press('ArrowRight');
  await page.locator('.tl-layer .tl-ev__motion').first().waitFor({state:'attached'});
  assert.equal((await tabs.boundingBox()).x,left,'tabs stay in place when changing views');
  assert.equal(await page.locator('#lanes-mode:focus[aria-selected=true]').count(),1);
  assert.equal(await page.locator('.workspace-tools [data-lane-action=latest]').count(),1);
  assert.equal(await page.locator('#collaboration-panel .collab-btn[data-lane-action=latest]').count(),0);
  const result=await page.evaluate(({runId,humanId,managerId,jobs})=>{
    const violations=[];
    const paths=member=>[...document.querySelectorAll(`.tl-layer .tl-bar[data-member="${CSS.escape(member)}"]`)].map(el=>el.getBBox());
    const x=member=>{
      const head=document.querySelector(`[data-lane-member="${CSS.escape(member)}"]`).getBoundingClientRect();
      return (head.left+head.right)/2-document.querySelector('.tl-layer').getBoundingClientRect().left;
    };
    const startId='run_started:'+runId;
    function arrow(id,from,to) {
      const path=document.querySelector(`[data-ev="${CSS.escape(id)}"] .tl-ev__motion`);
      if (!path){violations.push(id+' lacks a directed arrow');return {};}
      const begin=path.getPointAtLength(0),end=path.getPointAtLength(path.getTotalLength());
      if(Math.abs(begin.x-x(from))>6||Math.abs(end.x-x(to))>8)violations.push(id+' points to the wrong lanes');
      return {begin,end};
    }
    function inside(member,points,label){
      const contains=p=>b=>p && p.x>=b.x && p.x<=b.x+b.width && p.y>=b.y && p.y<=b.y+b.height;
      if(!paths(member).some(b=>points.every(p=>contains(p)(b))))violations.push(label+' does not meet the same activation bar');
    }
    const opening=arrow(startId,humanId,managerId);
    if (document.querySelector('.tl-bar__fail, [data-lane-row^="trace_ended:"]')) violations.push('recovered interruption shown');
    if (paths(jobs[0].memberId).length!==1) violations.push('retry split the activation');
    const sent=[];
    for(const job of jobs){
      const note=document.querySelector(`[data-lane-row="${CSS.escape(job.request)}"]`);
      if(!note?.textContent.includes('点名') || !note.textContent.includes('@') || note.getAttribute('aria-label').includes('<mention:')) violations.push('missing mention projection '+job.request);
      const assigned=arrow(job.request,managerId,job.memberId),returned=arrow(job.handoff,job.memberId,managerId);
      inside(job.memberId,[assigned.end,returned.begin],job.memberId+' assignment and handoff');
      sent.push(assigned.begin);
    }
    inside(managerId,[opening.end,...sent],'human kickoff and manager dispatches');
    const note=document.querySelector(`[data-lane-row="${CSS.escape(startId)}"]`);
    const human=document.querySelector(`[data-lane-member="${CSS.escape(humanId)}"] .tl-member__name`).textContent;
    if(!note.getAttribute('aria-label').includes(human))violations.push('kickoff accessible sender disagrees with the arrow');
    return violations;
  },fixture);
  assert.deepEqual(result,[]);
}

async function prepareRuntime(home) {
  if (provider === 'dsh') {
    const dir = join(home,'.dsh');
    await mkdir(dir,{mode:0o700});
    await copyFile(join(process.env.DSH_HOME || join(homedir(),'.dsh'),'.credentials.yaml'),join(dir,'.credentials.yaml'));
    return { DSH_HOME: dir };
  }
  if (provider === 'codex') {
    const dir = join(home,'.codex');
    await mkdir(dir,{mode:0o700});
    await copyFile(join(process.env.CODEX_HOME || join(homedir(),'.codex'),'auth.json'),join(dir,'auth.json')).catch(error => {if(error.code!=='ENOENT')throw error;});
    return { CODEX_HOME: dir };
  }
  const config = join(home, '.claude');
  await mkdir(config, { mode: 0o700 });
  const source = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  for (const name of ['settings.json', '.credentials.json']) {
    await copyFile(join(source, name), join(config, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  return { CLAUDE_CONFIG_DIR: config };
}

async function checkDesktop(root) {
  const home = join(root,'home'), control = join(home,'.baton');
  const storage = desktopStoragePaths(control, { home, instance:bundle ? 'desktop' : 'desktop-dev', workspaceRoot: join(root,'work') });
  let app;
  try {
    await mkdir(control, {recursive:true,mode:0o700});
    await mkdir(storage.dataRoot,{recursive:true,mode:0o700});
    const auth = createAuth({ databasePath: storage.BATON_AUTH_DB_PATH });
    const password = randomBytes(24).toString('hex');
    try { await auth.setAdministrator('trace-qa',password); } finally { auth.close(); }
    await writeStorageLocation(control,{version:1,workspaceRoot:storage.BATON_WORKSPACE_ROOT,previousRuntimeRoots:[]});
    const store = createStore({databasePath:storage.BATON_DB_PATH,workspaceRoot:storage.BATON_WORKSPACE_ROOT,configurationDirectory:control});
    let team, run, pending, geometry;
    try {
      store.updateWorkspaceSettings({workspaceRoot:storage.BATON_WORKSPACE_ROOT});
      team=createTeam(store);
      if (!real) {run=await seedHistory(store,team,storage);pending=seedPendingQuestions(store,team);geometry=await seedArrowGeometry(store,team);}
    } finally {store.close();}
    const env={...process.env,HOME:home,TMPDIR:root,BATON_DESKTOP_DATA_ROOT:control,BATON_DESKTOP_RESIDENT:'0',BATON_LOG_DIR:join(root,'logs')};
    if (real) {
      Object.assign(env,await prepareRuntime(home));
      // Keep the chosen verification CLI first after macOS login-shell PATH initialization.
      const escapedPath=env.PATH.replaceAll("'", "'\\''");
      await writeFile(join(home,'.zprofile'), "export PATH='"+escapedPath+"'\n");
    }
    app=await electron.launch({...(bundle?{executablePath:join(resolve(bundle),'Contents/MacOS/Baton')} : {}),args:[...(bundle?[]:[resolve('apps/electron/main.mjs')]),'--user-data-dir='+join(home,'browser')],env,timeout:90000});
    const page=await app.firstWindow({timeout:90000});page.setDefaultTimeout(20000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:/,{timeout:90000});
    const origin=new URL(page.url()).origin;
    const api=(path,body)=>page.evaluate(async({path,body})=>{
      const r=await fetch(path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});
      const value=await r.json();if(!r.ok)throw Error(path+' '+r.status+' '+(value.error||'request failed'));return value;
    },{path,body});
    assert((await api('/api/health')).ok);
    await page.goto(origin+'/login');await page.locator('#username').fill('trace-qa');await page.locator('#password').fill(password);
    await page.locator('#login-form button[type=submit]').click();await page.waitForFunction(()=>document.querySelector('#account-name')?.textContent==='trace-qa');
    if(real) run=(await api('/api/tasks/'+team.task.id+'/run',{})).run;
    const endpoint='/api/runs/'+run.id;
    if(real){
      const expires=Date.now()+7*60000;
      let lastState='';
      for(;;){
        const ws=await api(endpoint+'/workspace?view=summary');
        const status=ws.run.status, key=status+'/'+(ws.run.traceCount ?? ws.traces.length);
        if(key!==lastState){console.log(provider,'real run',key);lastState=key;}
        if(status==='failed')throw Error('Real run failed: '+String(ws.run.failure?.message||'see runtime diagnostics').slice(0,350));
        if(status==='awaiting_acceptance')break;
        assert(Date.now()<expires,'real run deadline');await delay(1500);
      }
      assert.equal((await readFile(join(run.workspacePath,'trace-check.txt'),'utf8')).trim(),'BATON_TRACE_OK');
    }
    const rows=[];
    let cursor;
    do {
      const result=await api(endpoint+'/timeline?limit=17'+(cursor?'&before='+encodeURIComponent(cursor):''));
      assert(result.items.length<=17); rows.unshift(...result.items);
      cursor=result.hasMore?result.nextBefore:null;
    } while(cursor);
    assert.equal(new Set(rows.map(x=>x.id)).size,rows.length);
    const assigned=rows.find(x=>x.kind==='dispatch'), snapshot=rows.find(x=>x.kind==='artifact' && x.name==='trace-check.txt');
    assert.equal(assigned?.actorId,run.manager.id);assert.equal(assigned.recipientId,team.worker.id);
    if (!real) {
      const versions=rows.filter(r=>r.kind==='artifact'&&r.name==='trace-check.txt'&&r.workspaceVisible).sort((a,b)=>a.version-b.version);
      assert.equal(rows.find(r=>r.name==='work/.tools/binary.txt').workspaceVisible,false);
      assert.equal(versions.length,2);
      assert.equal((await api(endpoint+'/artifacts/'+versions[0].artifactId+'/content')).diff,null);
      assert.deepEqual((await api(endpoint+'/artifacts/'+versions[1].artifactId+'/content')).diff,{fromVersion:1,toVersion:2,added:1,removed:0});
    }
    assert(snapshot?.artifactId);assert.equal(snapshot.actorId,team.worker.id);
    assert(rows.some(x=>x.kind==='trace_ended'&&x.traceId===snapshot.traceId));
    const at=await api(endpoint+'/timeline?at='+encodeURIComponent(assigned.id)+'&limit=1');
    assert.equal(at.items[0].id,assigned.id);
    assert.deepEqual(assigned.batonTrace,{version:1,kind:'dispatch',ref:{source:'message',id:assigned.messageId}});
    let collaborationPage=await api(endpoint+'/collaboration?limit=100');
    let visible=collaborationPage.items.find(item=>item.id===assigned.messageId);
    while(!visible && collaborationPage.hasMore) {
      collaborationPage=await api(endpoint+'/collaboration?limit=100&before='+encodeURIComponent(collaborationPage.nextBefore));
      visible=collaborationPage.items.find(item=>item.id===assigned.messageId);
    }
    assert.deepEqual(visible?.batonTrace,assigned.batonTrace,'collaboration and lanes reference the same persisted assignment');
    if(real) {
      const runtime=await api(endpoint+'/timeline?runtime=1&limit=100');
      const publicEvent=runtime.items.find(item=>item.kind.startsWith('runtime_'));
      assert(publicEvent?.traceId && publicEvent.batonTrace.ref.source==='event','real native event has Baton Trace identity');
      const ws=await api(endpoint+'/workspace');
      const saved=ws.events.find(item=>item.id===publicEvent.batonTrace.ref.id);
      assert.deepEqual(saved?.data?.batonTrace,publicEvent.batonTrace,'adapter event survived persistence with unchanged identity');
    }
    const denied=await fetch(origin+endpoint+'/timeline');assert([401,403].includes(denied.status));
    if(geometry)await checkArrowGeometry(page,origin,geometry);
    await page.locator('.nav-item[data-view=communication]').click();
    const newChat=page.getByRole('button',{name:'发起沟通',exact:true});
    assert.equal(await newChat.innerText(),'');
    assert.equal(await newChat.getAttribute('title'),'发起沟通');
    await newChat.click();
    const picker=page.getByRole('dialog',{name:'新建对话',exact:true});
    await picker.waitFor();
    await picker.getByRole('button',{name:'关闭',exact:true}).click();
    await picker.waitFor({state:'hidden'});
    assert.equal(await newChat.evaluate(el=>document.activeElement===el),true);
    await page.goto(origin+'/runs/'+run.id);
    await page.locator('#collaboration-mode[aria-selected=true]').waitFor();
    assert.equal(await page.locator('.workspace-toolbar').evaluate(el=>el.offsetHeight),40);
    assert.equal(await page.locator('.workspace-tools button').count(),1);
    await page.locator('.workspace-tools [data-collaboration-latest]').click();
    const products=await api(endpoint+'/artifacts?limit=100');
    assert.deepEqual(products.items.map(row=>row.id).sort(),rows.filter(row=>row.kind==='artifact').map(row=>row.artifactId).sort());
    if (!real) {
      const start = '<h1>Large HTML fixture</h1><script>notAllowed()</script><!--', end = '--><p>End of file</p>';
      await writeFile(join(run.workspacePath, 'large.html'), start + 'x'.repeat(10 * 1024 * 1024 - start.length - end.length) + end);
    }
    await page.locator('#directory-mode').click();
    assert.equal(await page.locator('#directory-mode .tab-count').count(), 0);
    assert.deepEqual(await page.locator('.file-source-switch [data-ws-tab]').evaluateAll(nodes=>nodes.map(n=>n.dataset.wsTab)),['directory','diff']);
    if (!real) {
      await page.locator('[data-select-working-file="large.html"]').click();
      const frame = page.frameLocator('.working-html-preview');
      await frame.getByRole('heading', { name: 'Large HTML fixture' }).waitFor();
      await frame.getByText('End of file', { exact: true }).waitFor();
      assert.equal(await frame.locator('script').count(), 0);
      await page.locator('[data-working-mode="source"]').click();
      const size = await page.locator('#working-directory-panel .code-preview code').evaluate(el => el.textContent.length);
      assert.equal(size, 10 * 1024 * 1024);
      await page.locator('[data-working-mode="preview"]').click();
      await frame.getByRole('heading', { name: 'Large HTML fixture' }).waitFor();
      console.log('PASS desktop 10 MiB HTML static preview and complete source');
    }
    await page.locator('[data-select-working-file="trace-check.txt"]').click();
    async function checkBars() {
      const result=await page.evaluate(()=>{
        const panel=document.querySelector('#working-directory-panel:not([hidden]),#working-diff-panel:not([hidden])');
        const left=panel.querySelector('.file-source-switch').getBoundingClientRect(),right=panel.querySelector('.artifact-viewer-head').getBoundingClientRect();
        return { left:left.height,right:right.height,aligned:left.x===right.x || (left.top===right.top && left.bottom===right.bottom) };
      });
      assert.deepEqual(result,{left:40,right:40,aligned:true});
    }
    for(const width of [1320,760]){
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,820),width);
      await page.waitForFunction(w=>innerWidth===w,width);
      await checkBars();
      assert.equal(await page.locator('.workspace-tools [data-refresh-directory]').count(),1);
      await page.locator('.file-source-switch [data-ws-tab=diff]').click();
      await checkBars();
      assert.equal(await page.locator('.workspace-tools [data-refresh-changes]').count(),1);
      await page.locator('.file-source-switch [data-ws-tab=directory]').click();
    }
    assert.equal(await page.locator('[data-directory-path=venv],[data-directory-path=custom-python]').count(),0);
    await page.locator('#collaboration-mode').click();
    await page.locator('#lanes-mode').click();
    await page.locator('.nav-item[data-view=tasks]').click();
    await page.locator('[data-open-task="'+team.task.id+'"]').first().click();
    await page.locator('#collaboration-mode[aria-selected=true]').waitFor();
    await page.locator('#lanes-mode').click();
    await page.locator('[data-lane-row]').first().waitFor();
    assert.equal(await page.locator('.workspace-toolbar').evaluate(el=>el.offsetHeight),40);
    assert.equal(await page.locator('.tl-header').evaluate(el=>el.offsetHeight),63);
    console.log(real?'Real timeline':'Fixture timeline',rows.length,'rows');
    if (!real) {
      const cdp=await page.context().newCDPSession(page);
      const dimensions=()=>page.locator('.tl-scroll').evaluate(el=>({
        viewport:innerWidth,panel:el.clientWidth,excess:el.scrollWidth-el.clientWidth,
        lane:parseFloat(getComputedStyle(el).getPropertyValue('--tl-lane')),
        count:el.querySelectorAll('[data-lane-member]').length,
        notes:el.querySelector('.tl-notes-head').getBoundingClientRect().left,
      }));
      const metrics=async width=>{
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
        await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
        return dimensions();
      };
      try {
        // Design geometry: 16px lane padding + 56px per lane + a 224px record column.
        const wide=await metrics(2350), minimum=wide.count*56+224+16;
        assert.equal(wide.count,24);assert.equal(wide.excess,0);
        let threshold=wide.viewport-wide.panel+minimum;
        let fit=await metrics(threshold);
        threshold+=minimum-fit.panel;
        fit=await metrics(threshold);
        assert.equal(fit.panel,minimum);assert.equal(fit.excess,0);assert.equal(fit.lane,56);
        const below=await metrics(threshold-1);assert.equal(below.excess,1);
        const narrow=await metrics(760);
        assert(narrow.excess>100);
        const scroller=page.locator('.tl-scroll');
        // Check sticky-column geometry before requesting a page that redraws the lanes.
        const horizontal=await scroller.evaluate(el=>{
          el.scrollLeft=el.scrollWidth;
          return {left:el.scrollLeft,notes:el.querySelector('.tl-notes-head').getBoundingClientRect().left};
        });
        assert(horizontal.left>0,'the narrow lane canvas scrolls horizontally');
        assert.equal(horizontal.notes,narrow.notes);
        await scroller.evaluate(el=>el.scrollLeft=0);
        const olderPage=page.waitForResponse(r=>r.url().includes('/timeline?') && new URL(r.url()).searchParams.has('before'));
        await scroller.evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new WheelEvent('wheel',{deltaY:-1000}));});
        await olderPage;
        await page.waitForFunction(()=>document.querySelector('.tl-scroll').scrollTop>4);
      } finally {await cdp.send('Emulation.clearDeviceMetricsOverride');await cdp.detach();}
    }
    const lane=id=>page.locator('[data-lane-row="'+id+'"]');
    // Rows have design heights (messages 52px, files 30px) and long histories are
    // drawn around the viewport, so load every page from the top, then scroll
    // until the row is drawn.
    async function showRow(fact) {
      const scroll=page.locator('.tl-scroll:visible');
      const settle=()=>page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
      await page.waitForFunction(() => {
        const scroller=document.querySelector('.tl-scroll');
        scroller.scrollTop=0;
        scroller.dispatchEvent(new WheelEvent('wheel',{deltaY:-30}));
        return !scroller.querySelector('.tl-more') && Boolean(scroller.querySelector('[data-lane-row^="run_started:"]'));
      },null,{polling:80});
      for(let step=0;!(await lane(fact.id).count());step++){
        assert(step<400,'lane row '+fact.id+' is reachable by scrolling');
        await scroll.evaluate(el=>{el.scrollTop+=el.clientHeight/2;});await settle();
      }
      await lane(fact.id).click();
    }
    assert.doesNotMatch(await page.locator('.tl-notes-head').innerText(),/派工|指令/);
    await showRow(assigned);
    await page.locator('[data-lane-action=console]:visible').click();
    await page.locator('[data-turn-message-id="'+assigned.startMessageId+'"]').waitFor();
    await page.keyboard.press("Escape");await page.locator("#console-panel[open]").waitFor({state:"detached"});
    await page.locator('#collaboration-mode').click();
    await page.locator('#lanes-mode').click();
    await showRow(snapshot);
    if (!real) {
      const untouched = rows.find(r=>r.name==='checkout/untouched.txt');
      assert.equal(untouched.workspaceVisible,true);
      assert.equal(await lane(untouched.id).count(),0);
      assert.equal(await lane(rows.find(r=>r.name==='checkout/created.txt').id).count(),1);
      assert.equal(await lane(rows.find(r=>r.name==='checkout/edited.txt').id).count(),1);
      assert.equal(await lane(rows.find(r=>r.name==='work/.tools/binary.txt').id).count(),0);
    }
    await page.locator('[data-lane-action=snapshot]:visible').click();
    await page.getByText('BATON_TRACE_OK',{exact:false}).last().waitFor();await page.keyboard.press('Escape');
    const tools=page.locator('.workspace-tools');
    const files=tools.locator('[data-lane-action=files]');
    await files.click();
    assert.equal(await files.getAttribute('aria-pressed'),'false');
    await files.click();
    assert.equal(await files.getAttribute('aria-pressed'),'true');
    if (!real) {
      // Restore a cloned file without writing another timeline event.
      await writeFile(join(run.workspacePath,'checkout','edited.txt'),'baseline');
      const rechecked = page.waitForResponse(r=>r.url().endsWith('/working-directory/changes'));
      await tools.locator('[data-lane-action=latest]').click();
      await rechecked;
      await showRow(snapshot);
      assert.equal(await lane(rows.find(r=>r.name==='checkout/edited.txt').id).count(),0);
      assert.equal(await lane(rows.find(r=>r.name==='checkout/created.txt').id).count(),1);
    }
    await tools.locator('[data-lane-action=replay]').click();
    await tools.locator('.tl-progress:not([hidden])').waitFor({state:'attached'});
    for(const speed of [2,4,1]){
      const control=tools.locator(`[data-lane-speed="${speed}"]`);
      await control.click();
      assert.equal(await control.getAttribute('aria-pressed'),'true');
    }
    assert.equal((await api(endpoint+'/workspace?view=summary')).run.status,'awaiting_acceptance');
    for(const width of [1320,760]){
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,820),width);
      await page.waitForFunction(w=>innerWidth===w,width);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await page.locator('.workspace-toolbar').evaluate(bar=>{
        const frame=bar.getBoundingClientRect(), tabs=bar.querySelector('[role=tablist]').getBoundingClientRect();
        return [...bar.querySelectorAll('.workspace-tools button')].every(button=>{
          const rect=button.getBoundingClientRect();
          return rect.left>=tabs.right && rect.right<=frame.right && rect.top>=frame.top && rect.bottom<=frame.bottom;
        });
      }),true,'replay controls fit beside the tabs');
    }
    await tools.locator('[data-lane-action=replay]').click();
    assert.equal(await tools.locator('[data-lane-speed]').count(),0);
    assert.equal(await tools.locator('.tl-progress').getAttribute('hidden'),'');
    await tools.locator('[data-lane-action=latest]').click();
    if(real){
      const ws=await api(endpoint+'/workspace');
      assert(ws.traces.some(t=>t.agentId===run.manager.id&&t.sessionMode==='resume'&&t.providerSessionId),'manager resumed its native session');
    }
    await page.locator('[data-open-completion-confirm]').click();await page.locator('#ack-completion').check();await page.locator('#confirm-completion').click();
    await page.waitForFunction(async ep=>(await(await fetch(ep+'/workspace?view=summary')).json()).run.status==='completed',endpoint);
    if(pending){
      await page.goto(origin+'/runs/'+pending.runId);
      await page.getByRole('tab',{name:'记录',exact:true}).waitFor();
      await page.getByRole('tab',{name:'记录',exact:true,description:'2 条待你回复'}).waitFor();
      await page.locator('#lanes-mode').click();
      const selected=pending.questions[1];
      await page.locator('[data-lane-row="message:'+selected.id+'"]').click();
      await page.locator('[data-lane-action=reply]:visible').click();
      const form=page.locator('[data-clarification-batch]').filter({has:page.locator('[data-clarification-question="'+selected.id+'"]')});
      const input=form.locator('[name=content]');
      await input.fill('确认第二项');
      const response=page.waitForResponse(r=>r.url().endsWith('/runs/'+pending.runId+'/messages')&&r.request().method()==='POST');
      await form.locator('.clarification-submit').click();assert.ok((await response).ok());
      const answered=await api('/api/runs/'+pending.runId+'/workspace');
      assert.deepEqual(answered.pendingQuestions.map(q=>q.id),[pending.questions[0].id]);
      assert( answered.messages.some(m=>m.replyToMessageId===selected.id&&m.recipient.id===selected.sender.id));
    }
    const args=['tasks','timeline',team.task.id,'--limit','5','--endpoint-file',join(control,'desktop-endpoint.json'),'--json'];
    const cli=bundle
      ? await execute(join(resolve(bundle),'Contents/Resources/cli/baton'),args,{env})
      : await execute(process.execPath,[resolve('cli/main.mjs'),...args],{env});
    assert.equal(JSON.parse(cli.stdout).ok,true);assert.deepEqual(errors,[]);
    const executable=bundle ? join(resolve(bundle),'Contents/Resources/cli/baton') : process.execPath;
    if (!real) {
      const hidden=rows.find(r=>r.name==='work/.tools/binary.txt');
      const lookup=[...(bundle?[]:[resolve('cli/main.mjs')]),...args,'--at',hidden.id];
      const result=await execute(executable,lookup,{env});
      assert.equal(JSON.parse(result.stdout).data.items.find(row=>row.id===hidden.id).workspaceVisible,false);
      assert.match((await execute(executable,lookup.filter(arg=>arg!=='--json'),{env})).stdout,/当前文件不可见/);
    }
    const artifactArgs=['tasks','artifacts',team.task.id,'--all','--endpoint-file',join(control,'desktop-endpoint.json')];
    const invoke=extra=>execute(executable,[...(bundle?[]:[resolve('cli/main.mjs')]),...artifactArgs,...extra],{env});
    const cliProducts=JSON.parse((await invoke(['--json'])).stdout).data;
    assert.ok(!Object.hasOwn(products,"fileCount") && !Object.hasOwn(cliProducts,"total"));
    assert.deepEqual(cliProducts.items.map(row=>row.id).sort(),products.items.map(row=>row.id).sort());
    assert.doesNotMatch((await invoke([])).stdout,/\d+ 个文件|条版本记录/);
    console.log('PASS '+(real?provider:'persisted fixture')+' → HTTP, CLI, lanes, console, snapshot, replay and human confirmation');
  } finally {
    if(app)await app.close();
  }
}

// The parent owns cleanup because a failed native launch can terminate the
// Playwright process before its JavaScript finally block runs.
async function runIsolated() {
  const root=await mkdtemp(join(process.platform==='darwin'?'/private/tmp':tmpdir(),'baton-tl-'));
  const home=join(root,'home'), control=join(home,'.baton');
  try {
    const worker=fork(fileURLToPath(import.meta.url),[...process.argv.slice(2),'--desktop-worker']);
    const exited=once(worker,'exit');
    worker.send({root});
    const [code,signal]=await exited;
    assert.equal(code,0,'Electron acceptance worker failed'+(signal?' ('+signal+')':''));
  } finally {
    if(process.platform==='darwin')await createDaemonService({label:daemonLabel(control,false),controlRoot:control,home}).remove();
    await rm(root,{recursive:true,force:true});
    await assert.rejects(stat(root),e=>e.code==='ENOENT');
  }
}
if(process.send && process.argv.includes('--desktop-worker')) {
  const [{root}]=await once(process,'message');
  process.disconnect();
  await checkDesktop(root);
} else {
  await runIsolated();
}
