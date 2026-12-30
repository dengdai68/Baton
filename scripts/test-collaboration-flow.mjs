import { openMemberConsole, assertSingleConsole } from '../tests/helpers/task-console.mjs';
import { scrollEarlier } from '../tests/scroll-history.mjs';
import {desktopStoragePaths} from '../apps/electron/runtime-paths.mjs';
import {writeStorageLocation} from '../server/storage-layout.mjs';
// Isolated Electron/API/CLI presentation acceptance; all work is a terminal
// Store fixture. This script does not invoke Providers or operator instances.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import {tmpdir} from 'node:os';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { createFixtureStore } from '../tests/fixture-store.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { createAuth } from '../server/auth.mjs';
import { execute as cli } from '../cli/main.mjs';
import { executionContent, promptSnapshot } from '../server/runtime/local-cli.mjs';

const root = await mkdtemp(join(tmpdir(),'baton-collaboration-flow-'));
process.env.BATON_LOG_DIR = join(root, 'logs');
const appBundle = process.env.BATON_COLLABORATION_APP;
const home = join(root, 'home');
const data = appBundle ? join(home, '.baton') : join(root, 'client');
await mkdir(home, { recursive: true });
await mkdir(data,{recursive:true,mode:0o700});
const storage=desktopStoragePaths(data,{home,workspaceRoot:join(root,'work'),instance:appBundle?'desktop':'desktop-dev'});
await mkdir(storage.dataRoot,{recursive:true});
const password = randomBytes(24).toString('hex');
const auth = createAuth({ databasePath: join(data, 'auth.sqlite') });
await auth.setAdministrator('flow-qa', password); auth.close();
const s = createFixtureStore({ databasePath:storage.BATON_DB_PATH,configurationDirectory:data, workspaceRoot: join(root, 'work') });
const run = s.createRun(s.listTasks()[0].id);
const openingTask = s.createTask({managerAgentId:'system_project_manager', title:'创建记录验证', objective:'第一段任务描述。\n\n第二段保留原文。', memberAgentIds:['system_project_manager']});
const openingRun = s.createRun(openingTask.id);
// Keep the isolated run free of provider messages while checking its first row.
s.updateRun(openingRun.id,{status:'paused'});
s.updateRun(run.id, { status: 'running' }); s.setTaskStatus(run.taskId, 'running');
const analyst = s.getRunAgent(run.id, 'agent_analyst'), tester = s.getRunAgent(run.id, 'agent_tester');
const actor = agent => ({ type: 'agent', id: agent.id, name: agent.name });
const initial = s.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: 'requirements', purpose: 'manager', dedupeKey: 'initial-manager' });
s.claimDispatch(run.id);
const trace = (dispatch, agent) => { const t = s.createTrace(run.id, { workflowNodeId: dispatch.workflowNodeId, agentId: agent.id, type: dispatch.purpose }); s.attachDispatchTrace(dispatch.id, t.id); return t; };
const t0 = trace(initial, run.manager);
const assignment = s.addMessage({ runId: run.id, traceId: t0.id, sender: actor(run.manager), recipientAgentId: analyst.id, kind: 'manager_decision', content: 'FLOW_ASSIGN：请需求分析明确角色管理的验收要求。' });
s.completeTrace(t0.id); s.completeDispatch(initial.id);
const work = s.enqueueDispatch(run.id, { recipientAgentId: analyst.id, workflowNodeId: 'requirements', purpose: 'node', sourceMessageId: assignment.id, dedupeKey: 'handoff:' + initial.id });
s.claimDispatch(run.id); const t1 = trace(work, analyst);
assert.ok(run.workspacePath.startsWith(root + '/'));
await mkdir(run.workspacePath, { recursive: true });
const files = createRunFiles({ root: storage.BATON_RUN_FILES_ROOT });
s.attachTracePrompt(t0.id, await files.writePromptSnapshot(run.id,t0.id,promptSnapshot('FLOW_TURN_START: original manager input')));
for(let i=0;i<120;i++)s.addEvent({type:'runtime.event',runId:run.id,actor:actor(run.manager),message:'FLOW_MANAGER_LOG_'+i,data:{traceId:t0.id,auditVersion:2,providerEventType:'assistant',presentation:'text'}});
const before = await files.snapshotWorkspace(run.workspacePath);
await writeFile(join(run.workspacePath, 'review.md'), '# FLOW_FILE\n技术检查完成，听感未验证。\n');
const captured = await files.captureWorkspaceChanges({ runId: run.id, traceId: t1.id, workspacePath: run.workspacePath, before });
s.acceptNodeResult(run.id, 'requirements', t1.id, { summary: 'Fixture file evidence' }, captured.artifacts);
const question = s.askQuestion(work.id, { audience: 'agent', recipientAgentId: tester.id, question: 'FLOW_QUESTION：请确认需要覆盖的失败路径。' }, t1.id);
s.completeTrace(t1.id);
const consult = s.claimDispatch(run.id); const tB = trace(consult, tester);
s.answerQuestion(run.id, question.id, 'FLOW_ANSWER：请覆盖非法绑定和引用删除拒绝。', actor(tester), tB.id, [], {resumeRequester:true});
s.completeTrace(tB.id); s.completeDispatch(consult.id);
const continued = s.claimDispatch(run.id); assert.equal(continued.id,work.id); const t2 = trace(continued, analyst);
const handoffReport = '# FLOW_HANDOFF\n\n**需求分析和验收标准已经交付。**\n\n' + Array.from({length:10},(_,i)=>`- 第 ${i+1} 条验收要求`).join('\n');
const handoff = s.addMessage({ runId: run.id, traceId: t2.id, sender: actor(analyst), kind: 'handoff', content: handoffReport });
const malformedReport='FLOW_MALFORMED：按"0.3s 到 60°"写。\n\n**未验证，等待审片。**';
const malformedHandoff=s.addMessage({runId:run.id,traceId:t2.id,sender:actor(analyst),kind:'handoff',content:'```json\n'+JSON.stringify({summary:malformedReport,handoff:{recipientAgentId:run.manager.id}}).replace('\\"0.3s 到 60°\\"','"0.3s 到 60°"')+'\n```'});
s.completeTrace(t2.id); s.completeDispatch(work.id);
const followup = s.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: 'requirements', purpose: 'manager', dedupeKey: 'delivery:' + work.id });
s.claimDispatch(run.id); const tManager = trace(followup, run.manager);
s.completeTrace(tManager.id); s.completeDispatch(followup.id);
const workInstruction = s.addMessage({ runId: run.id, recipientAgentId: 'agent_engineer', kind: 'human_instruction', content: 'FLOW_WORK_INSTRUCTION：请继续执行。' });
const instruction = s.enqueueDispatch(run.id, { recipientAgentId: 'agent_engineer', workflowNodeId: 'development', purpose: 'instruction', sourceMessageId: workInstruction.id });
s.claimDispatch(run.id); const failed = trace(instruction, s.getRunAgent(run.id, 'agent_engineer'));
s.completeTrace(failed.id, { status: 'failed', error: 'FLOW_OLD_ERROR：一次临时故障' });
s.addEvent({ type: 'trace.failed', runId: run.id, actor: actor(s.getRunAgent(run.id, 'agent_engineer')), message: 'FLOW_OLD_ERROR：一次临时故障', data: { traceId: failed.id, auditVersion: 2, failureKind: 'provider' } });
s.retryDispatch(instruction.id, 'FLOW_OLD_ERROR：一次临时故障', 0);
s.addEvent({ type: 'dispatch.retry_scheduled', runId: run.id, message: 'FLOW_RETRY：保留原始重试说明。', data: { dispatchId: instruction.id } });
s.claimDispatch(run.id); const recovered = trace(instruction, s.getRunAgent(run.id, 'agent_engineer'));
s.completeTrace(recovered.id); s.completeDispatch(instruction.id);
s.attachTracePrompt(recovered.id, await files.writePromptSnapshot(run.id, recovered.id, promptSnapshot('FLOW_PROMPT_ALIGNMENT：提示词与会话 ID 对齐验证。')));
for(const content of [executionContent({thinking:'FLOW_THINKING：先核对输入，再检查交付。'}),{version:1,fields:{thinking:{text:'',redacted:true,truncated:false}}},executionContent({thinking:'FLOW_FILTERED：继续检查\nAPI_KEY=SECRET_SENTINEL\n其余正文保留。'})]) {
 const contentRef=await files.writeConsoleContent(run.id,recovered.id,content);
 s.addEvent({type:'runtime.event',runId:run.id,actor:actor(s.getRunAgent(run.id,'agent_engineer')),message:'模型正在整理执行方案',data:{auditVersion:2,traceId:recovered.id,presentation:'thinking',providerEventType:'assistant',contentRef}});
}

const currentFailure = s.createTrace(run.id, {workflowNodeId:'design',agentId:'agent_designer',type:'node'});
s.completeTrace(currentFailure.id,{status:'failed',error:'FLOW_CURRENT_ERROR'});
s.addMessage({ runId: run.id, sender: { type: 'system', id: 'baton', name: 'Baton' }, recipientAgentId: run.manager.id, kind: 'coordination_notice', content: 'FLOW_NOTICE：上一次派工未能送达，需要重新安排。' });
s.addMessage({ runId: run.id, kind: 'instruction', content: 'FLOW_HUMAN：补充给整个团队的说明。' });
for (let i = 0; i < 35; i++) s.addMessage({ runId: run.id, sender: actor(analyst), kind: 'progress', content: `FLOW_PROGRESS_${i}：展示夹具 <img src=x onerror="window.flowInjected=true">` });
const linkedOutput = join(files.traceDirectory(run.id, tManager.id), 'output');
await mkdir(join(linkedOutput, 'docs'), { recursive:true });
await writeFile(join(linkedOutput, 'docs', 'report.md'), '[查看原文](../result.txt) [外部网页](https://example.org) [越界](/etc/passwd)');
await writeFile(join(linkedOutput, 'result.txt'), 'FLOW_LINKED_OUTPUT');
const final = s.addMessage({ runId: run.id, traceId: tManager.id, sender: actor(run.manager), kind: 'manager_decision', content: `FLOW_FINAL：已交付 [review.md](review.md)。[查看执行报告](${encodeURI(linkedOutput)}/docs/report.md)。技术检查完成，听感仍未验证。` });
s.requestHumanAcceptance(run.id, { traceId: tManager.id, summary: 'FLOW_ACCEPTANCE：请人类核对交付与未验证项。' });
s.addMessage({ runId: run.id, sender: { type: 'system', id: 'baton', name: 'Baton' }, recipientAgentId: run.manager.id, kind: 'escalation', content: 'FLOW_PLATFORM_FAILURE：自动失败升级摘要。' });
s.confirmRunCompletion(run.id);
s.addEvent({ type: 'run.failed', runId: run.id, message: 'FLOW_FAILURE_NOTICE：执行失败', data: { error: 'FLOW_OLD_ERROR：一次临时故障' } });
const scrollRuns = [];
for (const theme of ['light','dark']) for (const width of [1320, 760]) {
  const task = s.createTask({managerAgentId:'system_project_manager',title:`协作回复滚动 ${width}`,objective:'隔离界面回归，不调用 Provider',memberAgentIds:['system_project_manager', analyst.id]});
  const current = s.createRun(task.id);
  s.initializeDispatches(current.id);
  const dispatch = s.claimDispatch(current.id);
  s.enqueueDispatch(current.id,{recipientAgentId:analyst.id,workflowNodeId:dispatch.workflowNodeId,purpose:'instruction',dedupeKey:'scroll-second-question'});
  const peer = s.claimDispatch(current.id);
  for (let index=0;index<65;index++) s.addMessage({runId:current.id,sender:actor(analyst),recipientAgentId:current.manager.id,kind:'handoff',content:`SCROLL_HISTORY_${width}_${index}\n\n${'历史记录内容。'.repeat(20)}`});
  const report=s.addMessage({runId:current.id,sender:actor(analyst),recipientAgentId:current.manager.id,kind:'handoff',content:'```json\n'+JSON.stringify({summary:malformedReport,handoff:{recipientAgentId:current.manager.id}}).replace('\\"0.3s 到 60°\\"','"0.3s 到 60°"')+'\n```'});
  const trace = s.createTrace(current.id,{agentId:dispatch.recipientAgentId,workflowNodeId:dispatch.workflowNodeId,type:dispatch.purpose});
  s.attachDispatchTrace(dispatch.id,trace.id);
  const question = s.askUser({runId:current.id,taskId:task.id,agentId:dispatch.recipientAgentId,dispatchId:dispatch.id,traceId:trace.id},
    {questions:[{question:`1. SCROLL_QUESTION_${width}：请确认回复内容。`,reason:'内容'},
      {question:'请选择范围',reason:'范围',multiSelect:theme==='light',allowInput:false,options:[{label:'全部'},{label:'部分'}]}]});
  s.completeTrace(trace.id);
  const secondQuestion = s.askQuestion(peer.id,{audience:'human',question:`SCROLL_SECOND_QUESTION_${width}：请再确认一次。`},null);
  s.pauseRun(current.id,'隔离界面回归；回复不能启动 Provider');
  scrollRuns.push({runId:current.id,taskId:task.id,width,questionId:question.questionId,secondQuestionId:secondQuestion.id,theme,reportId:report.id});
}
const timeChat=s.openCommunication({kind:'agent',targetId:analyst.id});s.sendCommunication(timeChat.id,{content:'沟通日期显示回归',clientRequestId:'message-time-fixture'});s.completeCommunication(timeChat.id,s.claimCommunication(timeChat.id).id,'消息保留月日和时分。');
s.close();

await writeStorageLocation(data,{version:1,workspaceRoot:join(root,'work'),previousRuntimeRoots:[]});
const app = await electron.launch({ ...(appBundle ? { executablePath: resolve(appBundle, 'Contents/MacOS/Baton'), args: [] } : { args: ['apps/electron/main.mjs'] }), env: { ...process.env, HOME: home, BATON_DESKTOP_RESIDENT:'0', BATON_DESKTOP_DATA_ROOT: data, BATON_LOG_DIR: join(root, 'logs') }, timeout: 180000 });
try {
  const page = await app.firstWindow({ timeout: 180000 });
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/, { timeout:180000 });
  await page.addInitScript(() => {
    const original = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function(type, listener, ...rest) {
      if (type === 'run-event') window.flowRunListener = listener;
      return original.call(this, type, listener, ...rest);
    };
  });
  const origin = new URL(page.url()).origin;
  assert.equal((await page.request.get(origin + '/api/health')).status(), 200);
  await page.goto(origin + '/login');
  await page.locator('#username').fill('flow-qa'); await page.locator('#password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.locator('.sidebar .user-avatar').waitFor();
  assert.equal((await page.request.get(origin + '/api/runs/' + run.id + '/defects')).status(), 404);
  await page.goto(origin + '/runs/' + openingRun.id);
  for (let visit=0;visit<2;visit++) {
    if (visit) await page.reload();
    const first = page.locator('.collaboration-row').first();
    await first.locator('header > strong + time').waitFor();
    assert.equal(await page.locator('.collaboration-row').count(),1);
    assert.equal(await first.locator('header > strong').innerText(),'你');
    assert.equal(await first.locator('.collaboration-recipient,.collaboration-arrow').count(),0);
    assert.equal((await first.locator('.collaboration-body-content').innerText()).trim(),openingTask.objective);
  }
  console.log('PASS fresh task creation, compact header, description and reload');
  await page.goto(origin + '/runs/' + run.id);
  await page.locator('.collaboration-row').first().waitFor();
  if (!process.env.BATON_COLLABORATION_SCROLL_ONLY) {
  if (!await page.locator('#task-description-content').isVisible()) await page.locator('[data-toggle-task-details]').click();
  await page.locator('#task-description-content p').waitFor();
  assert.equal(await page.locator('.quality-risk-panel').count(), 0);
  const typography=await page.evaluate(()=>({description:getComputedStyle(document.querySelector('#task-description-content p')).fontSize,path:getComputedStyle(document.querySelector('.workspace-path span')).fontSize,descriptionHeading:getComputedStyle(document.querySelector('#task-description-content').previousElementSibling).fontSize,pathHeading:getComputedStyle(document.querySelector('.workspace-directory-details h5')).fontSize}));
  assert.equal(typography.description,typography.path);assert.equal(typography.descriptionHeading,typography.pathHeading);
  assert.doesNotMatch(await page.locator('#workspace-details').innerText(), /Defect|未关闭/);
  await page.locator('[data-toggle-task-details]').click();
  assert.equal(await page.locator('.collaboration-toolbar small, .collaboration-reference, .human-guide').count(), 0);
  assert.equal(await page.locator('#instruction-text').getAttribute('placeholder'), '输入消息…');
  let releaseDirectory;const directoryWait=new Promise(resolve=>releaseDirectory=resolve);
  let handledDirectory;const directoryHandled=new Promise(resolve=>handledDirectory=resolve);
  const delayDirectory=async route=>{await directoryWait;await route.continue();handledDirectory();};
  await page.route('**/working-directory?*',delayDirectory);await page.locator('#directory-mode').click();await page.locator('#working-directory-panel .region-skeleton').first().waitFor();
  assert.doesNotMatch(await page.locator('#working-directory-panel').innerText(),/读取中|正在读取|加载中/);releaseDirectory();await directoryHandled;await page.unroute('**/working-directory?*',delayDirectory);await page.locator('[data-ws-tab="collaboration"]').click();
  while (await page.locator('.human-message-list[data-history-before]').count()) { const response=page.waitForResponse(r=>r.url().includes('/collaboration?')&&r.url().includes('before=')); await scrollEarlier(page,'.human-message-list'); await response; await page.waitForTimeout(150); }
  const rows = page.locator('.collaboration-row');
  const row = marker => rows.filter({ has: page.locator('.collaboration-markdown, .collaboration-plain').filter({ hasText: marker }) });
    assert.equal(await row('FLOW_ASSIGN').count(), 1, 'assignment body is not duplicated by its Dispatch');
    assert.ok((await row('FLOW_ASSIGN').locator('header > strong').textContent()).includes(run.manager.name));
    assert.ok((await row('FLOW_HANDOFF').locator('header > strong').textContent()).includes(analyst.name));
    for (const marker of ['FLOW_QUESTION', 'FLOW_ANSWER', 'FLOW_HUMAN']) assert.equal(await row(marker).count(), 1, marker);
    assert.equal(await rows.locator('header > :not(strong,time,.record-console-icon),.clarification-reply-reference').count(),0);
    assert.equal(await rows.locator('header strong').filter({ hasText: '全体团队' }).count(), 0);
    for (const target of ['.collaboration-avatar','header strong button']) {
      await row('FLOW_HANDOFF').locator(target).click();
      assert.equal(await page.locator('#modal-content .employee-profile-name h3').innerText(), analyst.name);
      await page.locator('#modal-content [data-close-modal]').click();
    }
    assert.equal(await page.locator('.collaboration-delivery').count(), 0, 'no delivery status block below messages');
    assert.equal(await page.locator('.human-message-list').getByText('FLOW_FAILURE_NOTICE：执行失败', { exact: true }).count(), 0, 'technical failures are confined to console');
    assert.equal(await row('FLOW_PLATFORM_FAILURE').count(), 0, 'platform failure messages stay out of collaboration');
    assert.equal(await page.locator('#console-mode').count(), 0);
    assert.ok(!(await row('FLOW_HANDOFF').textContent()).includes('全流程协调'), 'execution metadata stays out of message body');
    await page.goto(origin+'/settings/appearance');
    await page.locator('[data-display-option=showRecordConsole]').uncheck();
    await page.goto(origin+'/runs/'+run.id);
    await page.locator('.collaboration-row').first().waitFor();
    assert.equal(await page.locator('[data-open-collaboration-trace]').count(),0);
    await page.goto(origin+'/settings/appearance');
    await page.locator('[data-display-option=showRecordConsole]').check();
    await page.goto(origin+'/runs/'+run.id);
    await page.locator('.collaboration-row').first().waitFor();
    while(await row('FLOW_ASSIGN').count()===0 && await page.locator('.human-message-list[data-history-before]').count())await scrollEarlier(page,'.human-message-list');
    const sourceLink = row('FLOW_ASSIGN').getByRole('button', { name: '本轮控制台' });
    assert.equal(await sourceLink.getAttribute('data-open-collaboration-trace'), t0.id, 'source invocation is retained');
    assert.equal(await sourceLink.getAttribute('data-start-message-id'),t0.inputMessageId);
    await sourceLink.click();
    const startPrompt=page.locator(`[data-turn-message-id="${t0.inputMessageId}"]`);
    await startPrompt.waitFor();await page.waitForFunction(id=>document.querySelector(`[data-turn-message-id="${id}"]`)?.open,t0.inputMessageId);
    assert.ok(await startPrompt.evaluate((node,id)=>{const card=node.closest('.console-execution');return card?.matches('section') && card.dataset.consoleExecution.startsWith(id+':');},t0.id),'precise reply opens the real Trace card as well as its prompt');
    await startPrompt.locator('.prompt-snapshot-text').waitFor().catch(async error=>{console.error('Prompt fixture diagnostics:',await startPrompt.innerText());throw error;});
    await page.waitForFunction(id=>{const e=document.querySelector(`[data-turn-message-id="${id}"]`),stream=e?.closest('.chat-stream');return stream && e.getBoundingClientRect().top>=stream.getBoundingClientRect().top && e.getBoundingClientRect().top<stream.getBoundingClientRect().top+140;},t0.inputMessageId);
    await page.locator('[data-close-task-console]').click();
    while(await page.locator('.human-message-list[data-history-before]').count()){const response=page.waitForResponse(r=>r.url().includes('/collaboration?')&&r.url().includes('before='));await scrollEarlier(page,'.human-message-list');await response;await page.waitForTimeout(150);}

    await sourceLink.click();
    await page.locator('#console-panel:modal').waitFor();
    await assertSingleConsole(page);
    assert.equal(await page.locator('#run-workspace').getAttribute('data-agent-id'),run.manager.id);
    assert.equal(await page.locator('.console-failure').count(), 0, 'other employee failure does not leak into this console');
    await page.locator('[data-close-task-console]').click();
    const executionLink = page.locator('[data-collaboration-record="' + workInstruction.id + '"]').getByRole('button', { name: '本轮控制台' });
    assert.equal(await executionLink.getAttribute('data-open-collaboration-trace'), recovered.id, 'records without source invocation open their real execution');
    await executionLink.click();
    assert.equal(await page.locator('.console-failure').count(), 0, 'successful invocation has no unrelated failure summary');
    const thinking=page.locator('[data-execution-kind="thinking"]');
    await thinking.filter({hasText:'FLOW_THINKING'}).waitFor();
    assert.match(await thinking.filter({hasText:'FLOW_THINKING'}).textContent(),/先核对输入，再检查交付/);
    await thinking.filter({hasText:'未保存可显示的思考正文'}).waitFor();
    assert.doesNotMatch(await thinking.filter({hasText:'未保存可显示的思考正文'}).textContent(),/已脱敏/);
    assert.match(await thinking.filter({hasText:'FLOW_FILTERED'}).textContent(),/其余正文保留/);
    assert.doesNotMatch(await thinking.allTextContents().then(items=>items.join('\n')),/SECRET_SENTINEL/);
    await page.screenshot({path:join(root,'thinking-content.png'),fullPage:true});
    // Exercise the real renderer through its SSE listener, then a summary
    // refresh. No Provider or operator data is involved in these UI probes.
    await page.locator('#trace-stream .log-row').first().waitFor();
    await page.locator('#trace-stream').evaluate(stream => {
      window.flowConsoleStream = stream;
      window.flowConsoleRow = stream.querySelector('.log-row');
      const body = stream.querySelector('[data-execution-kind="thinking"]');
      window.flowConsoleBody = body;
      const range = document.createRange(); range.selectNodeContents(body);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      window.flowSelectedText = getSelection().toString();
      stream.scrollTop = 0;
    });
    const appendEvent = {id:'ui-append-probe',runId:run.id,timestamp:new Date(Date.now()+1000).toISOString(),type:'runtime.event',actor:{type:'agent',id:recovered.agentId,name:'工程师'},message:'APPEND_PROBE',data:{auditVersion:2,traceId:recovered.id,presentation:'text'}};
    await page.evaluate(event => window.flowRunListener({data:JSON.stringify(event)}),appendEvent);
    await page.waitForTimeout(200);
    // Reception is independent of reading: live records keep arriving while the
    // reader stays on history (position, bodies and selection are asserted below).
    await page.locator('#trace-stream').getByText('APPEND_PROBE',{exact:true}).waitFor();
    assert.ok(await page.evaluate(() => document.querySelector('#trace-stream') === window.flowConsoleStream && window.flowConsoleRow.isConnected && window.flowConsoleBody.isConnected),'append retains stream and existing hydrated bodies');
    assert.ok(await page.evaluate(() => getSelection().toString() === window.flowSelectedText),'append keeps selected text');
    assert.equal(await page.locator('#trace-stream').evaluate(el=>el.scrollTop),0,'append does not pull reader away from history');
    const summaryResponse = page.waitForResponse(r=>r.url().includes('/workspace?view=compact'));
    await page.evaluate(event => window.flowRunListener({data:JSON.stringify({...event,id:'ui-summary-probe',type:'trace.completed'})}),appendEvent);
    await summaryResponse;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.querySelector('#trace-stream') === window.flowConsoleStream && document.querySelector('.console-history-controls'));
    assert.ok(await page.evaluate(() => window.flowConsoleRow.isConnected && window.flowConsoleBody.isConnected && getSelection().toString() === window.flowSelectedText),'summary refresh preserves the reading DOM and selection');
    await page.evaluate(()=>getSelection().removeAllRanges());
    await page.locator('[data-console-latest]').click();
    await page.locator('#trace-stream [data-execution-kind=thinking]').first().waitFor();
    await page.locator('#trace-stream').evaluate(stream=>{window.flowConsoleRow=stream.querySelector('.log-row');window.flowConsoleBody=stream.querySelector('[data-execution-kind=thinking]');stream.scrollTop=stream.scrollHeight;});
    const deliverLive = async event => {await page.locator('#trace-stream').evaluate(stream=>stream.scrollTop=stream.scrollHeight);await page.evaluate(event=>window.flowRunListener({data:JSON.stringify(event)}),event);};
    const toolEvent = (id, call, result=false) => ({...appendEvent,id,timestamp:new Date(Date.now()+2000).toISOString(),data:{auditVersion:2,traceId:recovered.id,presentation:result?'tool_result':'tool',toolName:'Bash',...(result?{toolResultId:call,status:'completed'}:{toolUseId:call})}});
    await deliverLive(toolEvent('ui-tool-one','ui-call-one'));
    await page.locator('[data-console-key="tool:ui-tool-one"]').waitFor();
    await page.locator('[data-console-key="tool:ui-tool-one"] > summary').click();
    await deliverLive(toolEvent('ui-tool-result','ui-call-one',true));
    await page.locator('[data-console-key="tool:ui-tool-one"] .console-tool-lines').filter({hasText:'已完成'}).waitFor();
    assert.equal(await page.locator('[data-console-key="tool:ui-tool-one"]').getAttribute('open'),'','tool completion preserves open disclosure');
    assert.ok(await page.evaluate(()=>window.flowConsoleRow.isConnected && window.flowConsoleBody.isConnected),'tool update leaves unrelated content intact');
    await deliverLive(toolEvent('ui-tool-two','ui-call-two'));
    await page.locator('[data-console-key="group:ui-tool-one"]').waitFor();
    await page.locator('[data-console-key="group:ui-tool-one"] > summary').click();
    await deliverLive(toolEvent('ui-tool-three','ui-call-three'));
    await page.locator('[data-console-key="group:ui-tool-one"] .tool-group-count').filter({hasText:'×3'}).waitFor();
    assert.equal(await page.locator('[data-console-key="group:ui-tool-one"]').getAttribute('open'),null,'group growth respects a manual collapse');
    await page.locator('[data-console-latest]').click();
    assert.equal(await page.locator('.console-failure, #console-failure-panel').count(),0,'console has no duplicate error banner');
    const errorLine = page.locator('.log-message.error', { hasText: 'FLOW_OLD_ERROR' });
    await errorLine.waitFor();
    assert.equal(await errorLine.evaluate(el => getComputedStyle(el).color), await page.locator('body').evaluate(el => { const probe=document.createElement('span');probe.style.color='var(--danger-ink)';el.append(probe);const color=getComputedStyle(probe).color;probe.remove();return color; }), 'historical failure stays red in the console log');
    await page.screenshot({ path: join(root, 'console-failure.png'), fullPage: true });
    await page.locator('[data-close-task-console]').click();
    const details = page.locator('#workspace-details');
    const wasOpen = await details.isVisible();
    if (!wasOpen) await page.locator('[data-toggle-task-details]').click();
    const failureBadge = id => details.locator('.task-member-row').filter({has:page.locator(`[data-task-member-detail="${id}"]`)}).locator('.task-member-error');
    assert.equal(await failureBadge('agent_engineer').count(),0,'successful retry clears employee error');
    await failureBadge('agent_designer').waitFor();
    if (!wasOpen) await page.locator('[data-toggle-task-details]').click();
    assert.equal(await page.locator('.collaboration-files, [data-collaboration-file], [data-collaboration-directory], [data-collaboration-jump], .collaboration-acceptance-detail').count(),0,'no automatic acceptance attachments or duplicate instructions');
    const showLatest = async () => {
      await Promise.all([
        page.waitForResponse(r=>r.url().includes('/collaboration?') && !r.url().includes('before=')),
        page.locator('[data-collaboration-latest]').click(),
      ]);
      await page.locator('.human-message-list[aria-busy=false]').waitFor();
      await row('FLOW_FINAL').waitFor();
    };
    await showLatest();
    assert.equal(await row('FLOW_FINAL').count(),1);
    assert.equal(await row('FLOW_FINAL').locator('header > strong + time').count(),1);
    assert.equal(await row('FLOW_ACCEPTANCE').count(),0,'same-invocation platform acceptance explanation does not duplicate the manager report');
    while(!await row('FLOW_HANDOFF').count() && await page.locator('.human-message-list[data-history-before]').count()){const response=page.waitForResponse(r=>r.url().includes('/collaboration?')&&r.url().includes('before='));await scrollEarlier(page,'.human-message-list');await response;await page.waitForTimeout(150);}
    const reportBody=row('FLOW_HANDOFF').locator('.collaboration-body-content');
    await reportBody.locator('h1').waitFor();
    assert.equal(await reportBody.locator('strong').count(),1,'full message renders Markdown');
    assert.equal(await reportBody.locator('li').count(),10,'full Markdown content is in the DOM');
    assert.doesNotMatch(await reportBody.textContent(),/rawResponse|"status"|\\n/);
    await row('FLOW_HANDOFF').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('[data-expand-collaboration-body]').count(),0);
    assert.ok(await reportBody.evaluate(el=>el.clientHeight >= el.scrollHeight-1 && el.clientHeight > parseFloat(getComputedStyle(el).lineHeight)*10),'long handoff renders without clipping');
    await page.screenshot({path:join(root,'handoff-full.png'),fullPage:true});
    await page.locator('#collaboration-mode').press('3');
    await page.locator('#console-panel:modal').waitFor();
    await page.locator('[data-close-task-console]').click();
    assert.ok(await reportBody.evaluate(el=>el.clientHeight >= el.scrollHeight-1),'closing the console keeps full content');
    assert.equal(await page.evaluate(() => Boolean(window.flowInjected)), false, 'record content remains safe');
    await showLatest();
    await row('FLOW_FINAL').scrollIntoViewIfNeeded();
    await page.screenshot({path:join(root,'acceptance-summary.png'),fullPage:true});
    const panel = page.locator('#working-directory-panel');
    await row('FLOW_FINAL').getByRole('link',{name:'查看执行报告'}).click();
    await panel.getByRole('link',{name:'查看原文'}).waitFor();
    assert.equal(await panel.getByRole('link',{name:'外部网页'}).getAttribute('target'),'baton-message-browser');
    assert.equal(await panel.getByRole('link',{name:'越界'}).count(),0);
    await panel.getByRole('link',{name:'查看原文'}).click();
    await panel.getByText('FLOW_LINKED_OUTPUT').waitFor();
    assert.equal(page.url(), origin + '/runs/' + run.id);
    await page.locator('#collaboration-mode').click();
    await row('FLOW_FINAL').getByRole('link',{name:'review.md'}).click();
    await panel.getByText('FLOW_FILE').waitFor();
    await page.locator('#collaboration-mode').click();
    console.log('PASS workspace and Trace output Markdown links stay in task Files');
    const sessionFile = join(root, 'cli/session.json'), endpointFile = join(data, 'desktop-endpoint.json');
    const args = ['--session-file', sessionFile, '--endpoint-file', endpointFile];
    await cli(['auth', 'login', '--username', 'flow-qa', '--password-stdin', ...args], { stdin: Readable.from([password + '\n']) });
    const records = await cli(['tasks', 'collaboration', run.taskId, '--all', ...args]);
    assert.ok(records.items.some(r => r.dispatchId === work.id && r.to === analyst.name));
    assert.ok(records.items.some(r => r.content === handoffReport),'CLI projects the same human report');
    assert.ok(records.items.some(r=>r.id===malformedHandoff.id && r.content===malformedReport),'CLI shares malformed historical envelope display extraction');
    const malformedRow=page.locator(`[data-collaboration-record="${malformedHandoff.id}"]`);
    // The list was reset to the latest page above; load history until the record is present.
    while(!await malformedRow.count() && await page.locator('.human-message-list[data-history-before]').count()){const response=page.waitForResponse(r=>r.url().includes('/collaboration?')&&r.url().includes('before='));await scrollEarlier(page,'.human-message-list');await response;await page.waitForTimeout(150);}
    await malformedRow.waitFor();
    assert.equal(await malformedRow.locator('pre').count(),0);assert.equal(await malformedRow.locator('strong').last().innerText(),'未验证，等待审片。');
    assert.equal(records.items.at(-1).id, 'task_created:' + run.taskId);
    assert.ok(records.items.slice(0,-1).every(r => r.category === 'message' && r.senderType !== 'system'));
    assert.ok(!records.items.some(r => r.content.includes('FLOW_NOTICE')));
    assert.ok(records.items.some(r => r.deliveries?.some(d => d.history.some(h => h.content?.includes('FLOW_RETRY')))), 'CLI retains execution facts');
    assert.ok(records.items.every(r => !('tone' in r) && !('statusCode' in r)));
    await writeFile(join(root, 'cli-records.json'), JSON.stringify(records, null, 2));
    assert.equal(await page.locator('[data-collaboration-filter]').count(),0,'collaboration exposes one complete chronological conversation');
    while(await row('FLOW_HUMAN').count()===0 && await page.locator('.human-message-list[data-history-before]').count()){
      const response=page.waitForResponse(r=>r.url().includes('/collaboration?') && r.url().includes('before='));
      await scrollEarlier(page,'.human-message-list');const olderPage=await (await response).json();
      if(olderPage.items.length)await page.locator(`[data-collaboration-record="${olderPage.items[0].id}"]`).waitFor();else break;
    }
    await row('FLOW_HUMAN').waitFor();assert.equal(await row('FLOW_ASSIGN').count(),1,'employee and human records remain together');
    await showLatest();
  while (await page.locator('.human-message-list[data-history-before]').count()) { const response=page.waitForResponse(r=>r.url().includes('/collaboration?')&&r.url().includes('before=')); await scrollEarlier(page,'.human-message-list'); await response; await page.waitForTimeout(150); }
  await page.locator('.human-message-list').evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: join(root, 'flow-wide.png'), fullPage: true });
  await app.evaluate(({ BrowserWindow }, origin) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(origin)).setContentSize(760, 800), origin);
  await page.waitForFunction(() => innerWidth === 760);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'narrow collaboration has no page overflow');
  await page.locator('.human-message-list').evaluate(el => { el.scrollTop = 0; });
  await page.screenshot({ path: join(root, 'flow-narrow.png'), fullPage: true });
  for (const theme of ['light', 'dark']) for (const width of [1320, 760]) {
    await app.evaluate(({ BrowserWindow }, { origin, width }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(origin)).setContentSize(width, 800), { origin, width });
    await page.waitForFunction(width => innerWidth === width, width);
    await page.goto(origin + '/settings/appearance'); await page.locator(`[name="theme"][value="${theme}"]`).check();
    await page.goto(origin + '/runs/' + run.id);
    // Progressive collaboration phases replace the list once; measuring a
    // replaced node yields 0×0. Measure only a connected, laid-out avatar.
    await page.waitForFunction(() => {
      const row = document.querySelector('.collaboration-row:not(.from-human)');
      const avatar = row?.querySelector('.collaboration-avatar');
      return Boolean(row?.isConnected && avatar?.isConnected && avatar.getBoundingClientRect().width);
    }, null, { polling: 100 });
    const messageLayout = await page.locator('.collaboration-row:not(.from-human)').first().evaluate(row => {
      const avatar=row.querySelector('.collaboration-avatar'), header=row.querySelector('header'), content=row.querySelector('.collaboration-content');
      const av=avatar.getBoundingClientRect(), body=content.getBoundingClientRect(), style=getComputedStyle(row);
      return { avatarWidth:av.width, avatarHeight:av.height, radius:getComputedStyle(avatar).borderRadius, indent:body.x-av.right, headerTime:Boolean(header.querySelector('time[title]')), border:style.borderBottomWidth, width:row.getBoundingClientRect().width, container:row.parentElement.clientWidth-parseFloat(getComputedStyle(row.parentElement).paddingLeft)-parseFloat(getComputedStyle(row.parentElement).paddingRight) };
    });
    assert.deepEqual([messageLayout.avatarWidth,messageLayout.avatarHeight,messageLayout.radius],[28,28,'30%'],'message identity matches the Graphite design');
    assert.ok(Math.abs(messageLayout.indent-12)<1,'body aligns beside the 28px avatar with a 12px gutter');
    assert.ok(messageLayout.headerTime,'compact header time retains the full timestamp in its title');
    assert.equal(messageLayout.border,'1px','messages retain a light divider');
    assert.ok(messageLayout.width>=messageLayout.container-12,'message rows follow the available pane width');
    await page.screenshot({path:join(root,`graphite-records-${theme}-${width}.png`),fullPage:true});
    while(await row('FLOW_HUMAN').count()===0 && await page.locator('.human-message-list[data-history-before]').count()){await scrollEarlier(page,'.human-message-list');await page.waitForTimeout(150);}
    await row('FLOW_HUMAN').waitFor();
    const humanLayout=await row('FLOW_HUMAN').evaluateAll(([row])=>({border:getComputedStyle(row).borderBottomWidth,width:row.getBoundingClientRect().width,container:row.parentElement.clientWidth-parseFloat(getComputedStyle(row.parentElement).paddingLeft)-parseFloat(getComputedStyle(row.parentElement).paddingRight),bubble:row.querySelector('.collaboration-content').getBoundingClientRect().width}));
    assert.equal(humanLayout.border,'1px','human messages also have full-width dividers');
    assert.ok(humanLayout.width>=humanLayout.container-12 && humanLayout.bubble<=humanLayout.width*.72+1,'only the human bubble is width-constrained');
    await openMemberConsole(page, 'agent_engineer');
    const prompt = page.locator(`[data-console-key="prompt:${recovered.id}"]`);
    await prompt.waitFor(); if (await prompt.getAttribute('open') === null) await prompt.locator('summary').click();
    const text = prompt.locator('.prompt-snapshot-text'); await text.waitFor();
    const session = prompt.locator('.console-session-id');
    assert.ok(Math.abs((await text.boundingBox()).x - (await session.boundingBox()).x) < 1, 'native session label aligns with the prompt content box');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: join(root, `prompt-session-${theme}-${width}.png`), fullPage: true });
  }
  }
  for (const {runId,taskId,width,questionId,secondQuestionId,theme,reportId} of scrollRuns) {
    console.log(`CHECK ${theme} ${width}: collaboration history and message dates`);
    await page.goto(origin+'/settings/appearance');await page.locator(`[name=theme][value=${theme}]`).check();
    await app.evaluate(({BrowserWindow},{origin,width})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin)).setContentSize(width,800),{origin,width});
    await page.waitForFunction(width=>innerWidth===width,width);
    await page.goto(origin+'/runs/'+runId);
    const questionSection=page.locator(`[data-clarification-question="${questionId}"]`);
    await questionSection.waitFor();
    const cardColor = await questionSection.evaluate(el=>getComputedStyle(el).backgroundColor);
    assert.equal(cardColor,theme==='dark'?'rgb(24, 25, 29)':'rgb(255, 255, 255)');
    assert.equal(await questionSection.locator('.clarification-question-content').innerText(),`SCROLL_QUESTION_${width}：请确认回复内容。`);
    assert.equal(await page.locator('#instruction-text').isDisabled(),true,'pending answers disable the ordinary composer');
    assert.equal(await page.locator('[data-send-instruction]').isDisabled(),true);
    assert.ok((await page.locator('#instruction-text').boundingBox()).height<=50,'composer starts with two readable lines');
    assert.equal(await page.locator('label[for="instruction-text"]').getAttribute('class'),'sr-only','composer keeps its accessible name');
    await page.locator('.collaboration-markdown').first().waitFor();
    const malformed=page.locator(`[data-collaboration-record="${reportId}"]`);assert.equal(await malformed.locator('pre').count(),0);assert.equal(await malformed.locator('strong').last().innerText(),'未验证，等待审片。');
    const cliRecords=await cli(['tasks','collaboration',taskId,'--all','--endpoint-file',join(data,'desktop-endpoint.json')],{home});assert.ok(cliRecords.items.some(item=>item.id===reportId && item.content===malformedReport),'CLI and App display the same historical report');
    const latestIds=await page.locator('[data-collaboration-record]').evaluateAll(rows=>rows.map(row=>row.dataset.collaborationRecord));
    assert.equal(await page.locator('[data-collaboration-older]').count(),0);
    let releaseOlder;
    const pendingOlder = new Promise(resolve => { releaseOlder = resolve; });
    const failOlder = async route => {
      if (!new URL(route.request().url()).searchParams.has('before')) return route.continue();
      await pendingOlder;
      await route.fulfill({status:503,json:{error:'CONTROLLED_OLDER_READ_FAILURE'}});
    };
    await page.route('**/api/runs/'+runId+'/collaboration?*',failOlder);
    const scrolling = scrollEarlier(page,'.human-message-list');
    const loading = page.locator('.human-message-list').locator('[role=status] span').filter({hasText:'正在加载更早记录'});
    try { await loading.waitFor(); } finally { releaseOlder(); await scrolling; }
    await page.getByText('CONTROLLED_OLDER_READ_FAILURE',{exact:false}).waitFor();
    assert.equal(await loading.count(), 0);
    assert.equal(await page.locator('[data-collaboration-record]').count(),latestIds.length,'failed older request preserves every current row');
    await page.unroute('**/api/runs/'+runId+'/collaboration?*',failOlder);
    const anchorId=latestIds[0],anchor=page.locator(`[data-collaboration-record="${anchorId}"]`);
    const anchorTop=await anchor.evaluate(row=>row.getBoundingClientRect().top-row.closest('.human-message-list').getBoundingClientRect().top);
    await page.locator('[data-retry-collaboration]').click();
    await page.waitForFunction(count=>document.querySelectorAll('[data-collaboration-record]').length>count,latestIds.length);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(await page.locator('[data-collaboration-record]').evaluateAll((rows,ids)=>rows.map(row=>row.dataset.collaborationRecord).filter(id=>ids.includes(id)),latestIds),latestIds,'previously visible records remain after prepending');
    const anchorAfter=await anchor.evaluate(row=>row.getBoundingClientRect().top-row.closest('.human-message-list').getBoundingClientRect().top);
    assert.ok(Math.abs(anchorAfter-anchorTop)<2,`visible anchor stays in place (${width}: ${anchorTop} → ${anchorAfter})`);
    assert.match(await anchor.locator('header time').innerText(),/\d+月\d+日 \d{2}:\d{2}/);
    const firstRecord = await page.locator('.collaboration-row').first().getAttribute('data-collaboration-record');
    const historyTop = await page.evaluate(()=>{const el=document.querySelector('.human-message-list');el.scrollTop=120;return el.scrollTop;});
    assert.ok(historyTop>0,'fixture has scrollable history');
    const reply = `SCROLL_REPLY_${width}`;
    const failSend=Promise.withResolvers();
    const rejectMessage = async route=>{await failSend.promise;return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'SCROLL_EXPECTED_FAILURE'})});};
    await page.route('**/api/runs/'+runId+'/messages',rejectMessage);
    const pending = await cli(['tasks','questions',taskId,'--endpoint-file',join(data,'desktop-endpoint.json')],{home});
    assert.equal(pending.items.find(q=>q.id===questionId).clarification.questions[1].allowInput,false);
    const answer = questionSection.locator('input[type=text][name=content]');
    await answer.fill(reply);
    const form = questionSection.locator('xpath=ancestor::form[1]');
    assert.equal(await form.locator('[type=submit]').isDisabled(),true);
    assert.equal(await form.locator('[data-clarification-question]').nth(1).locator('[name=content]').count(),0);
    await form.locator('[data-clarification-option]').first().check();
    assert.deepEqual(await answer.evaluate(input => {
      const frame = getComputedStyle(input.closest('.message-composer-input'));
      const field = getComputedStyle(input);
      const outer = getComputedStyle(input.closest('.collaboration-content'));
      return [outer.borderTopWidth,outer.paddingLeft,frame.borderTopWidth,frame.outlineStyle,frame.boxShadow,
        field.borderTopWidth,field.outlineStyle,field.boxShadow];
    }), ['0px','0px','1px','none','none','0px','none','none'], 'only the focused input frame has a border');
    await questionSection.locator('xpath=ancestor::form[1]').locator('[type=submit]').click();
    // Clicking the card scrolls it into view. Read earlier messages during the pending request.
    await page.locator('.human-message-list').evaluate((el,top)=>el.scrollTop=top,historyTop);
    failSend.resolve();
    await page.getByText('SCROLL_EXPECTED_FAILURE',{exact:true}).waitFor();
    assert.equal(await questionSection.locator('[name=content]').inputValue(),reply,'a rejected card reply preserves its draft');
    assert.equal(await page.locator('#instruction-text').isDisabled(),true,'the ordinary composer stays disabled while a question remains');
    await page.screenshot({path:join(root,`reply-failure-${theme}-${width}.png`)});
    assert.equal(await page.locator('.collaboration-row').first().getAttribute('data-collaboration-record'),firstRecord,'failed reply keeps the historical page');
    const failureTop = await page.locator('.human-message-list').evaluate(el=>el.scrollTop);
    assert.ok(Math.abs(failureTop-historyTop)<2,`failed reply preserves the reading position (${width}: ${historyTop} → ${failureTop})`);
    await page.unroute('**/api/runs/'+runId+'/messages',rejectMessage);
    // Keep the original workspace summary and collaboration page stale until
    // the card has processed the real, persisted POST receipt.
    const workspaceUrl = '**/api/runs/'+runId+'/workspace?*';
    const collaborationUrl = '**/api/runs/'+runId+'/collaboration?*';
    const staleWorkspace = await page.request.get(origin+'/api/runs/'+runId+'/workspace?view=compact');
    const staleRecords = await page.request.get(origin+'/api/runs/'+runId+'/collaboration?limit=30&human=false');
    const oldWorkspace = route => route.fulfill({response:staleWorkspace});
    const oldRecords = route => route.fulfill({response:staleRecords});
    await page.route(workspaceUrl,oldWorkspace);
    await page.route(collaborationUrl,oldRecords);
    const sendReply = async (id, content) => {
      const section=page.locator(`[data-clarification-question="${id}"]`);
      await section.locator('[name=content]').fill(content);
      const response = page.waitForResponse(res=>res.request().method()==='POST' && res.url().endsWith('/api/runs/'+runId+'/messages'));
      await section.locator('xpath=ancestor::form[1]').locator('[type=submit]').click();
      const receipt = await response;
      assert.ok(receipt.ok());
      if (id === questionId) {
        const {message} = await receipt.json();
        assert.equal(message.replyToMessageId,id);
        const repeated = await cli(['tasks','reply',taskId,'--file','-','--endpoint-file',join(data,'desktop-endpoint.json')],
          {home,stdin:Readable.from([receipt.request().postData()])});
        assert.equal(repeated.replayed,true);
        assert.equal(repeated.message.id,message.id);
        assert.deepEqual(message.clarificationAnswer.answers.map(row=>row.content),[content,'全部']);
      }
      await page.locator('.collaboration-row.from-human:not([data-outgoing-state])').filter({hasText:content}).waitFor();
    };
    try {
      await sendReply(questionId,reply);
      const displayed = page.locator('.collaboration-row.from-human').filter({hasText:reply});
      assert.deepEqual(await displayed.locator('.clarification-answer-question').allTextContents(),
        [`1. SCROLL_QUESTION_${width}：请确认回复内容。`,'2. 请选择范围'],'each answer immediately includes its original question');
      assert.equal(await page.locator(`[data-clarification-question="${questionId}"]`).count(),0,'the answered card closes while reads are stale');
      assert.equal(await page.locator(`[data-clarification-question="${secondQuestionId}"]`).count(),1,'the other question remains open');
      assert.equal(await page.locator('.collaboration-unread').textContent(),'1');
    } finally {
      await page.unroute(workspaceUrl,oldWorkspace);
      await page.unroute(collaborationUrl,oldRecords);
    }
    await page.locator('.collaboration-row.from-human').filter({hasText:reply}).waitFor();
    await page.waitForFunction(()=>{const el=document.querySelector('.human-message-list');return el&&el.scrollHeight-el.scrollTop-el.clientHeight<2;});
    assert.equal(await page.locator('#instruction-text').isDisabled(),true,'another pending question keeps the ordinary composer disabled');
    const workspace = await (await page.request.get(origin+'/api/runs/'+runId+'/workspace?view=compact')).json();
    assert.equal(workspace.run.status,'paused','scroll verification does not start execution');
    assert.equal(workspace.run.traceCount,1,'no Provider is invoked');
    const latestPage = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/runs/'+runId+'/collaboration' && !url.searchParams.has('before');
    });
    await page.locator('[data-collaboration-latest]').click();
    const latest = await (await latestPage).json();
    await page.waitForFunction(cursor => document.querySelector('.human-message-list[aria-busy="false"]')?.dataset.historyBefore === cursor,latest.nextBefore);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const beforeOlder=await page.locator('[data-collaboration-record]').count();
    await page.waitForFunction(() => {
      const list=document.querySelector('.human-message-list[data-history-before][aria-busy="false"]');
      if (!list) return false;
      list.scrollTo({top:0,behavior:'instant'});
      list.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));
      return true;
    });
    await page.waitForFunction(count=>document.querySelectorAll('[data-collaboration-record]').length>count,beforeOlder);
    assert.equal(await page.locator('.collaboration-row.from-human').filter({hasText:reply}).count(),1,'new reply remains when older history is added');
    await page.locator('[data-collaboration-latest]').click();
    await page.locator('.collaboration-row.from-human').filter({hasText:reply}).waitFor();
    await page.waitForFunction(()=>{const el=document.querySelector('.human-message-list');return el&&el.scrollHeight-el.scrollTop-el.clientHeight<2;});
    const bottomReply = `SCROLL_BOTTOM_REPLY_${width}`;
    await page.route(workspaceUrl,oldWorkspace);
    await page.route(collaborationUrl,oldRecords);
    try {
      await sendReply(secondQuestionId,bottomReply);
      assert.equal(await page.locator('[data-clarification-question]').count(),0,'the last saved reply closes every answer card');
      assert.equal(await page.locator('#instruction-text').isEnabled(),true,'all saved answers unlock the ordinary composer');
      assert.equal(await page.locator('.collaboration-unread').count(),0);
    } finally {
      await page.unroute(workspaceUrl,oldWorkspace);
      await page.unroute(collaborationUrl,oldRecords);
    }
    await page.locator('.collaboration-row.from-human').filter({hasText:bottomReply}).waitFor();
    await page.waitForFunction(()=>{const el=document.querySelector('.human-message-list');return el&&el.scrollHeight-el.scrollTop-el.clientHeight<2;});
    const staticRow = page.locator(`[data-clarification-static-question="${questionId}:0"]`);
    await staticRow.waitFor({state:'attached',timeout:5000});
    const offset = await staticRow.evaluate(el=>{
      const top=node=>{const range=document.createRange();range.selectNodeContents(node);return range.getClientRects()[0].top;};
      return top(el.querySelector('span'))-top(el.querySelector('div p'));
    });
    assert.ok(Math.abs(offset)<2,'question number aligned with text: '+offset);
    const persisted = await (await page.request.get(origin+'/api/runs/'+runId+'/collaboration?limit=30&human=false')).json();
    const batchReplies = persisted.items.filter(row=>row.replyToMessageId===questionId);
    assert.equal(batchReplies.length,1);
    assert.deepEqual(batchReplies[0].clarificationAnswers.map(answer=>answer.question),[`SCROLL_QUESTION_${width}：请确认回复内容。`,'请选择范围']);
    const after = await (await page.request.get(origin+'/api/runs/'+runId+'/workspace?view=compact')).json();
    assert.equal(after.run.status,'paused');assert.equal(after.run.traceCount,1);
    await page.screenshot({path:join(root,`reply-latest-${theme}-${width}.png`)});
    await page.goto(origin+'/communication/'+timeChat.id);await page.locator('[data-chat-message]').first().waitFor();
    for(const label of await page.locator('[data-chat-message] header time').allTextContents())assert.match(label,/\d+月\d+日 \d{2}:\d{2}/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'dated chat timestamps fit the narrow layout');
    await page.screenshot({path:join(root,`message-time-${theme}-${width}.png`)});
    console.log(`PASS ${theme} ${width}: retained pages, anchor, dated messages, malformed report, CLI, reply failure/success`);
  }
  console.log('PASS' + ' ' + (appBundle ? 'packaged' : 'source') + (process.env.BATON_COLLABORATION_SCROLL_ONLY ? ' collaboration reply scroll' : ' collaboration flow') + '; evidence: ' + root);
} finally {
  // A failed desktop startup can leave the close handshake waiting on its error
  // window. Bound cleanup to this test-owned process and retain the original error.
  const cleanup = setTimeout(() => { console.warn('Isolated Electron cleanup exceeded 10s; terminating the test-owned process.'); app.process().kill('SIGKILL'); }, 10000);
  cleanup.unref();
  try { await app.close().catch(() => {}); } finally { clearTimeout(cleanup); }
}
