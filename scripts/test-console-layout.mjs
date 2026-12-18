import {writeStorageLocation} from '../server/storage-layout.mjs';
// Isolated presentation test. No real employee/provider invocation is started.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {testEnvironment} from './run-tests.mjs';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {_electron as electron} from 'playwright-core';
import {desktopStoragePaths} from '../apps/electron/runtime-paths.mjs';
import {createAuth} from '../server/auth.mjs';
import {createCatalogFixtureStore as createStore} from '../tests/fixture-store.mjs';
import {createRunFiles} from '../server/run-files.mjs';

const root=await mkdtemp(join(tmpdir(),'baton-console-layout-')),bundle=process.env.BATON_CONSOLE_LAYOUT_APP;
const storage=desktopStoragePaths(join(root,'.baton'),{home:root,instance:bundle?'desktop':'desktop-dev'}),password=randomBytes(24).toString('hex');
const auth=createAuth({databasePath:storage.BATON_AUTH_DB_PATH});await auth.setAdministrator('layout-test',password);auth.close();
const store=createStore({databasePath:storage.BATON_DB_PATH,configurationDirectory:storage.BATON_DESKTOP_CONTROL_ROOT,workspaceRoot:storage.BATON_WORKSPACE_ROOT});
const task=store.createTask({managerAgentId:'system_project_manager',title:'Console layout verification',objective:'Isolated visual check',memberAgentIds: store.listTeams()[0].memberAgentIds,workflowTemplateId:'software_delivery'}),run=store.createRun(task.id);
const trace=store.createTrace(run.id,{agentId:run.manager.id,workflowNodeId:'development',type:'node'});
store.completeTrace(trace.id,{status:'completed'});store.pauseRun(run.id,'Presentation only; never start Provider');
const markdown=['## 长正文排版','',...Array.from({length:18},(_,i)=>`${i+1}. 正文列表第 ${i+1} 项：编号应完整可见，长段落应由时间线统一滚动。`),'','> 引用内容与正文保持相同的阅读区域。','','```js','  const answer = 42;','```','', '| 列 | 值 |','| --- | --- |','| 内容 | 正常显示 |','','[说明](https://example.com)','<em>**原文**</em>'].join('\n');
const files=createRunFiles({root:storage.BATON_RUN_FILES_ROOT});
const contentRef=await files.writeConsoleContent(run.id,trace.id,{version:1,fields:{text:{text:markdown,redacted:false,truncated:false}}});
store.addEvent({type:'runtime.event',runId:run.id,actor:{type:'agent',id:run.manager.id,name:run.manager.name},message:'Markdown layout fixture',data:{auditVersion:2,traceId:trace.id,presentation:'text',providerEventType:'assistant',contentRef}});store.close();
await writeStorageLocation(storage.BATON_DESKTOP_CONTROL_ROOT,{version:1,workspaceRoot:storage.BATON_WORKSPACE_ROOT,previousRuntimeRoots:[]});
await writeFile(join(storage.BATON_DESKTOP_CONTROL_ROOT,'desktop-preferences.json'),JSON.stringify({language:'zh-CN'}));
const app=await electron.launch({...(bundle?{executablePath:resolve(bundle,'Contents/MacOS/Baton')}:{}),args:[...(bundle?[]:['apps/electron/main.mjs']),`--user-data-dir=${join(root,'profile')}`],env:{...testEnvironment({...process.env,HOME:root}),BATON_DESKTOP_RESIDENT:'0',BATON_DESKTOP_DATA_ROOT:storage.BATON_DESKTOP_CONTROL_ROOT},timeout:120000});
const evidence={root,cases:[]};console.log('EVIDENCE '+root);
try {
  const page=await app.firstWindow();await page.waitForURL(/^http:\/\/127\.0\.0\.1:/,{timeout:60000});const origin=new URL(page.url()).origin;
  await page.goto(origin+'/login');await page.locator('#username').fill('layout-test');await page.locator('#password').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.locator('.sidebar .user-avatar').waitFor();
  for(const theme of ['light','dark'])for(const width of [1320,760]) {
    await app.evaluate(({BrowserWindow},{width,origin})=>BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith(origin)).setContentSize(width,800),{width,origin});
    await page.goto(origin+'/settings/appearance');await page.locator(`[name=theme][value=${theme}]`).check();
    await page.goto(origin+'/runs/'+run.id);await page.locator('#collaboration-mode').press('3');
    const body=page.locator('.console-body-text');
    await body.waitFor();
    assert.equal(await body.textContent(),markdown);
    assert.equal(await body.locator('*').count(),0);
    const layout=await body.evaluate(element=>{
      const css=getComputedStyle(element);
      return {whiteSpace:css.whiteSpace,maxHeight:css.maxHeight,overflowY:css.overflowY,scrollHeight:element.scrollHeight,clientHeight:element.clientHeight};
    });
    assert.equal(layout.whiteSpace,'pre-wrap');assert.equal(layout.maxHeight,'none');assert.equal(layout.overflowY,'visible');assert.ok(layout.clientHeight>=layout.scrollHeight-1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await body.scrollIntoViewIfNeeded();await page.screenshot({path:join(root,`${theme}-${width}.png`)});
    evidence.cases.push({theme,width,layout});
  }
  evidence.result='PASS';console.log('PASS console plain text: exact contents, wide/narrow, two themes and one vertical scroller');
}catch(error){evidence.result='FAIL';evidence.error=error.message;throw error;}
finally{await writeFile(join(root,'evidence.json'),JSON.stringify(evidence,null,2));await app.close();}
