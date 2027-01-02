// Isolated shared media/automation presentation. No Provider or operator data.
import assert from 'node:assert/strict';
import {_electron as electron} from 'playwright-core';
import sharp from 'sharp';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {createCatalogFixtureStore} from '../tests/fixture-store.mjs';
import {createRunFiles} from '../server/run-files.mjs';
import {createAuth} from '../server/auth.mjs';
import {storageDatabasePath,writeStorageLocation} from '../server/storage-layout.mjs';
import {testEnvironment} from './run-tests.mjs';
const root=await mkdtemp(join(tmpdir(),'baton-media-')),home=join(root,'home'),bundle=process.env.BATON_MEDIA_APP,data=bundle?join(home,'.baton'):join(root,'client'),work=join(root,'work');
await mkdir(home,{mode:0o700});await mkdir(data,{recursive:true,mode:0o700});
const password=randomBytes(24).toString('hex'),auth=createAuth({databasePath:join(data,'auth.sqlite')});await auth.setAdministrator('media-qa',password);auth.close();
const store=createCatalogFixtureStore({databasePath:storageDatabasePath(data),configurationDirectory:data,workspaceRoot:work}),files=createRunFiles({root:join(work,'records'),communicationsRoot:join(work,'communications')}),chat=store.openCommunication({kind:'agent',targetId:'agent_analyst'});
const raster=(width,height)=>sharp({create:{width,height,channels:3,background:'#3980b5'}}).png().toBuffer();
const images=[{name:'横图.png',width:1200,height:600,bytes:await raster(1200,600)},{name:'竖图.PNG',width:240,height:1200,bytes:await raster(240,1200)},{name:'小图.png',width:32,height:20,bytes:await raster(32,20)}],fileBytes=Buffer.from('原始文件下载字节保持。'),attachments=[];
for(const [name,bytes] of [...images.map(x=>[x.name,x.bytes]),['说明文件.3mf',fileBytes],['损坏图片.png',Buffer.from('not an image')]])attachments.push(store.registerCommunicationAttachment(chat.id,await files.writeCommunicationAttachment(chat.id,name,bytes)));
const chatDir=store.prepareCommunicationWorkspace(chat.id,join(work,'communications'));
await mkdir(chatDir,{recursive:true});
await writeFile(join(chatDir,'横图.png'),images[0].bytes);
store.sendCommunication(chat.id,{content:'图片直接展示，文件保持下载卡片。',attachmentIds:attachments.map(x=>x.id),clientRequestId:'media-fixture'});store.completeCommunication(chat.id,store.claimCommunication(chat.id).id,'[横图](横图.png)');
const task=store.createTask({managerAgentId:'system_project_manager',title:'图片与附件展示验证',objective:'只检查呈现，不执行模型。',memberAgentIds:['system_project_manager']}),run=store.createRun(task.id);
const taskFiles=[];for(const [name,bytes] of [...images.map(x=>[x.name,x.bytes]),['说明文件.3mf',fileBytes]])taskFiles.push(store.registerRunAttachment(run.id,await files.writeRunAttachment(run.id,name,bytes)));
const taskMessage=store.addMessage({runId:run.id,content:'任务图片与附件。',attachmentIds:taskFiles.map(x=>x.id)});
const taskDir=store.getRunTask(run.id).workspacePath;
await mkdir(taskDir,{recursive:true});
const longName='协作记录图片预览'.repeat(9)+'.png';
await writeFile(join(taskDir,longName),images[0].bytes);
const reply=store.addMessage({runId:run.id,sender:{type:'agent',id:'system_project_manager',name:'员工'},content:`[横图](${longName})`});
store.pauseRun(run.id);
const auto=store.saveAutomation({managerAgentId:'system_project_manager',title:'素材整理',objective:'保留自动化描述和触发记录回归。',memberAgentIds:['system_project_manager'],cron:'0 9 * * *',enabled:false}),trigger=store.triggerAutomation(auto.id);store.requestHumanAcceptance(trigger.runId);store.close();
await writeStorageLocation(data,{version:1,workspaceRoot:work,previousRuntimeRoots:[]});
const app=await electron.launch({...(bundle?{executablePath:resolve(bundle,'Contents/MacOS/Baton'),args:[]}:{args:['apps/electron/main.mjs']}),env:{...testEnvironment(process.env),HOME:home,BATON_DESKTOP_DATA_ROOT:data,BATON_LOG_DIR:join(root,'logs')},timeout:120000});
const evidence={root,packaged:Boolean(bundle),cases:[],errors:[]};console.log('EVIDENCE '+root);
try{
 const page=await app.firstWindow({timeout:120000});page.setDefaultTimeout(30000);page.on('pageerror',error=>evidence.errors.push(error.message));await page.waitForURL(/^http:\/\/127\.0\.0\.1:/);
 await page.locator('#username').fill('media-qa');await page.locator('#password').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#account-name')?.textContent==='media-qa');
 const origin=new URL(page.url()).origin,api=async path=>(await page.request.get(origin+path)).json();
 const size=async width=>{await app.evaluate(({BrowserWindow},{origin,width})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin)).setContentSize(width,800),{origin,width});await page.waitForFunction(width=>innerWidth===width,width);};
 const inline=async container=>{
  const id=await container.getAttribute('data-collaboration-record'),selector=id?`[data-collaboration-record="${id}"]`:'.communication-message-attachments';
  const handle=await page.waitForFunction(({selector,names})=>{const root=document.querySelector(selector);if(!root)return false;const rows=names.map(name=>[...root.querySelectorAll('img')].find(img=>img.alt===name));for(const img of rows)if(img)img.loading='eager';if(rows.some(img=>!img?.complete||!img.naturalWidth))return false;return rows.map(img=>{const r=img.getBoundingClientRect();return {name:img.alt,width:r.width,height:r.height};});},{selector,names:images.map(x=>x.name)});
  const sizes=await handle.jsonValue();for(const sample of images){const r=sizes.find(x=>x.name===sample.name);assert.ok(r.height>0&&r.height<=320.1&&r.height<=sample.height&&r.width<=sample.width,'inline images only shrink');assert.ok(Math.abs(r.width/r.height-sample.width/sample.height)<.02,'inline aspect ratio');if(sample.width===32){assert.equal(r.width,32);assert.equal(r.height,20);}}
 };
 const preview=async trigger=>{await trigger.click();const dialog=page.locator('.communication-image-viewer[open]');await dialog.waitFor();await dialog.locator('img').evaluate(img=>img.decode());const r=await dialog.boundingBox();assert.ok(r.x>=23&&r.y>=31&&r.width<=await page.evaluate(()=>innerWidth-48)&&r.height<=736,`bounded preview ${JSON.stringify(r)}`);return dialog;};
 const draft=async scope=>{
  await page.locator(`[data-${scope}-image-file]`).setInputFiles(images.map(x=>({name:x.name,mimeType:'image/png',buffer:x.bytes})));await page.locator(`[data-${scope}-file]`).setInputFiles({name:'很长的项目参考文件与交接说明.3mf',mimeType:'application/octet-stream',buffer:fileBytes});
  const list=page.locator(`[data-${scope}-attachments]`);await list.locator('img').first().evaluate(img=>img.decode());const tiles=await list.locator('.communication-draft-image,.pending').evaluateAll(rows=>rows.map(row=>{const r=row.getBoundingClientRect();return {width:r.width,height:r.height,y:r.y};}));assert.equal(tiles.length,4);assert.ok(tiles.every(x=>x.height===56));assert.equal(tiles[0].width,56);assert.ok(tiles.every(x=>x.y===tiles[0].y),'mixed drafts share a compact row');for(const image of await list.locator('img').all())assert.equal(await image.evaluate(img=>getComputedStyle(img).objectFit),'cover');return list;
 };
 const download=async(trigger,name,bytes)=>{const destination=join(root,randomBytes(5).toString('hex')+'-'+name);await app.evaluate(({BrowserWindow},destination)=>{globalThis.__mediaDownload=null;BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_event,item)=>{item.setSavePath(destination);item.once('done',(_event,state)=>globalThis.__mediaDownload=state);});},destination);await trigger.click();let state;for(let i=0;i<100&&!state;i++){state=await app.evaluate(()=>globalThis.__mediaDownload);if(!state)await new Promise(resolve=>setTimeout(resolve,100));}assert.equal(state,'completed');assert.deepEqual(await readFile(destination),bytes);};
 const imageUrl=`/api/communications/${chat.id}/attachments/${attachments[0].id}`;assert.equal((await fetch(origin+imageUrl+'?preview=1')).status,401);const response=await page.request.get(origin+imageUrl+'?preview=1');assert.equal(response.status(),200);assert.deepEqual(await response.body(),images[0].bytes);assert.equal((await page.request.get(origin+`/api/communications/${chat.id}/attachments/${attachments[4].id}?preview=1`)).status(),415);
 for(const theme of ['light','dark'])for(const width of [1320,760]){
  console.log('CHECK',theme,width);await size(width);await page.goto(origin+'/settings/appearance');await page.locator(`[name=theme][value=${theme}]`).check();await page.goto(origin+'/inbox');await page.locator('.inbox-item').first().waitFor();
  await page.locator('#nav-task-count').waitFor();
  if(width>1000){
    await page.locator('.sidebar-collapse').click();
    assert.equal(await page.locator('#nav-task-count').isVisible(),true,'attention remains visible after expansion');
    await page.locator('.sidebar-collapse').click();
  }
  assert.equal(await page.locator('#nav-task-count').isVisible(),true,'attention remains visible on the rail');
  await page.goto(origin+'/communication/'+chat.id);const records=page.locator('.communication-message-attachments').first();await records.waitFor();await inline(records);await records.locator('img[alt="损坏图片.png"]').locator('..').locator('.communication-image-error').waitFor();
  let dialog=await preview(records.locator('[data-chat-image]').filter({has:page.locator('img[alt="横图.png"]')}));await page.screenshot({path:join(root,`preview-${theme}-${width}.png`)});assert.equal(await dialog.locator('[data-image-download]').count(),0);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  dialog=await preview(page.locator('.communication-message .message-file-image'));
  await download(dialog.locator('header [data-image-download]'),'横图.png',images[0].bytes);await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  const tiny=records.locator('[data-chat-image]').filter({has:page.locator('img[alt="小图.png"]')});dialog=await preview(tiny);const small=await dialog.locator('img').boundingBox();assert.equal(small.width,32);assert.equal(small.height,20);await page.mouse.click(4,4);await dialog.waitFor({state:'detached'});assert.equal(await tiny.evaluate(el=>el===document.activeElement),true);await download(records.locator('[data-attachment-download]'),'说明文件.3mf',fileBytes);
  await draft('chat');await page.locator('#communication-input').fill('关闭预览后保留草稿');await preview(page.locator('[data-chat-attachments] [data-chat-image]').first());await page.keyboard.press('Escape');assert.equal(await page.locator('#communication-input').inputValue(),'关闭预览后保留草稿');await page.screenshot({path:join(root,`draft-${theme}-${width}.png`)});while(await page.locator('[data-remove-chat-attachment]').count())await page.locator('[data-remove-chat-attachment]').first().click();
  await page.goto(origin+'/runs/'+run.id);await page.locator('#instruction-text').waitFor();await draft('task');await page.screenshot({path:join(root,`task-draft-${theme}-${width}.png`)});await preview(page.locator('[data-task-attachments] [data-chat-image]').first());await page.keyboard.press('Escape');while(await page.locator('[data-remove-task-attachment]').count())await page.locator('[data-remove-task-attachment]').first().click();const record=page.locator(`[data-collaboration-record="${taskMessage.id}"]`);await record.waitFor();await inline(record);dialog=await preview(record.locator('[data-chat-image]').first());
  assert.equal(await dialog.locator('[data-image-download]').count(),0);await page.keyboard.press('Escape');
  const taskUrl=page.url();
  dialog=await preview(page.locator(`[data-collaboration-record="${reply.id}"] .message-file-image`));
  const title=dialog.locator('header strong');
  assert.equal(await title.getAttribute('title'),longName);
  assert.ok(await title.evaluate(el=>el.scrollWidth>el.clientWidth && el.clientWidth<=el.parentElement.clientWidth*2/3+1 && getComputedStyle(el).textOverflow==='ellipsis'));
  assert.ok(await dialog.locator('img').evaluate(img=>img.width===img.parentElement.clientWidth && img.height===img.parentElement.clientHeight));
  const icon=dialog.locator('header [data-image-download]');
  assert.equal(await icon.getAttribute('aria-label'),'下载');
  assert.equal(await icon.locator('svg').count(),1);
  await download(icon,longName,images[0].bytes);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  assert.equal(page.url(),taskUrl);await record.waitFor();
  assert.equal(await record.locator('[data-attachment-download]').count(),1);const workspace=await api('/api/runs/'+run.id+'/workspace?view=compact');assert.equal(workspace.run.status,'paused');assert.equal(workspace.run.traceCount,0);await page.screenshot({path:join(root,`task-sent-${theme}-${width}.png`)});
  await page.goto(origin+'/automations/'+auto.id);await page.locator('.automation-trigger-table').waitFor();await page.locator('.automation-config-objective').waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);evidence.cases.push({theme,width});console.log('PASS',theme,width);
 }
 assert.deepEqual(evidence.errors,[]);evidence.status='passed';console.log(JSON.stringify(evidence));
}catch(error){evidence.error=error.message;for(const page of app.windows())await page.screenshot({path:join(root,'failure.png')}).catch(()=>{});throw error;}
finally{await writeFile(join(root,'evidence.json'),JSON.stringify(evidence,null,2));await app.close();}
