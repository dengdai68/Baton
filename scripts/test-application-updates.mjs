import {tmpdir} from 'node:os';
import {storageDatabasePath,writeStorageLocation} from '../server/storage-layout.mjs';
// Isolated real Electron renderer/IPC and streamed-file QA. Native signed
// installation is an injected fixture, never a replacement of the operator app.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { createAuth } from '../server/auth.mjs';
import { createCatalogFixtureStore } from '../tests/fixture-store.mjs';

const root=await mkdtemp(join(tmpdir(),'app-updates-')),home=join(root,'home'),bundle=process.env.BATON_UPDATES_APP;
const data=bundle?join(home,'.baton'):join(root,'client');
await mkdir(home,{recursive:true,mode:0o700});
await mkdir(join(root,'work','records'),{recursive:true});
const password=randomBytes(24).toString('hex'),auth=createAuth({databasePath:join(data,'auth.sqlite')});
await auth.setAdministrator('updates-qa',password);auth.close();
const store=createCatalogFixtureStore({databasePath:storageDatabasePath(data),configurationDirectory:data,workspaceRoot:join(root,'work')});store.close();
await writeStorageLocation(data,{version:1,workspaceRoot:join(root,'work'),previousRuntimeRoots:[]});
const desktop=await electron.launch({...(bundle?{executablePath:resolve(bundle,'Contents/MacOS/Baton')}:{args:['apps/electron/main.mjs']}),env:{...process.env,HOME:home,BATON_DESKTOP_DATA_ROOT:data,BATON_LOG_DIR:join(root,'logs')},timeout:90000});
const evidence={root,bundle:bundle||'source',cases:[]};
try{
  const page=await desktop.firstWindow();await page.waitForURL(/^http:\/\/127\.0\.0\.1:/,{timeout:60000});
  const origin=new URL(page.url()).origin;
  await page.goto(origin+'/login');await page.locator('#username').fill('updates-qa');await page.locator('#password').fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#account-name')?.textContent==='updates-qa');
  await page.goto(origin+'/tasks');
  assert.match(await page.evaluate(()=>window.batonDesktop.checkAppUpdate().then(()=>'',e=>e.message)),/设置.*更新/,'production command rejects wrong route');
  assert.match(await page.evaluate(()=>window.batonDesktop.setAppUpdateChannel('beta').then(()=>'',e=>e.message)),/设置.*更新/,'production channel switch rejects wrong route');
  assert.match(await page.evaluate(()=>window.batonDesktop.setAutomaticUpdates(false).then(()=>'',e=>e.message)),/设置.*更新/);
  assert.ok(await page.evaluate(()=>window.batonDesktop.respondToAppUpdate('restart','9.9.9').then(()=>false,()=>true)));
  await page.goto(origin+'/settings/updates');
  await page.locator('[data-app-update-channel]').waitFor();
  const automatic=page.getByRole('switch',{name:'自动更新',exact:true});
  await page.locator('[data-app-update-automatic]:enabled:checked').waitFor();
  await automatic.uncheck();
  await page.waitForFunction(async()=>!(await window.batonDesktop.getAppUpdateState()).automaticUpdates);
  await page.reload();
  await page.locator('[data-app-update-automatic]:enabled:not(:checked)').waitFor();
  await automatic.check();
  await page.waitForFunction(async()=>(await window.batonDesktop.getAppUpdateState()).automaticUpdates);

  const moduleRoot=bundle?resolve(bundle,'Contents/Resources/app.asar'):resolve('.');
  // Inject fixture adapters into the real controller, not replacement DOM.
  await desktop.evaluate(async({ipcMain,BrowserWindow},{moduleRoot,root,origin})=>{
    const {join}=process.getBuiltinModule('node:path');
    const load=process.getBuiltinModule('node:module').createRequire(join(moduleRoot,'package.json'));
    const {createApplicationUpdates,downloadReleaseInstaller,RELEASE_ROOT}=load('./apps/electron/updates.mjs');
    if(typeof load('electron-updater').MacUpdater!=='function')throw Error('Native updater dependency is not packaged');
    const {isUpdateSender,isConsoleURL}=load('./apps/electron/policy.mjs');
    const {createHash}=process.getBuiltinModule('node:crypto');
    const bytes=Buffer.from('isolated fake DMG for update UI, never executed'),digest=createHash('sha256').update(bytes).digest('hex');
    const window=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin)),contents=window.webContents;
    const state=globalThis.batonUpdateFixture={mode:'stable',native:false,busy:true,installed:0,opened:null,finish:null,controller:null};
    const send=contents.send.bind(contents);
    contents.send=(channel,...args)=>{
      if(channel==='desktop:updates:changed' && args[0]?.currentVersion!=='1.0.0-beta.1')return;
      return send(channel,...args);
    };
    const published=version=>({tag_name:'v'+version,draft:false,prerelease:version.includes('-'),assets:[`Baton-${version}-arm64.dmg`,'latest-mac.yml'].map(name=>({name,state:'uploaded',size:bytes.length,digest:'sha256:'+digest,browser_download_url:`${RELEASE_ROOT}/download/v${version}/${name}`}))});
    state.channel='stable';state.saved=[];state.automatic=false;
    state.reset=()=>{
      state.controller?.stop();
      const controller=createApplicationUpdates({currentVersion:'1.0.0-beta.1',packaged:true,arch:'arm64',nativeInstall:state.native,cacheRoot:join(root,'updates'),channel:state.channel,
        automaticUpdates:state.automatic, saveAutomatic:async value=>{state.automatic=value;}, ignoredUpdate:state.ignored,
        saveIgnored:async version=>{state.ignored=version;},
        readLatest:async()=>{
          if(state.mode==='offline')throw Error('离线检查失败');
          if(state.mode==='none')return null;
          return published(state.mode==='beta'?'2.0.0-beta.2':'1.0.0');
        },
        // The beta channel reads GitHub's list: a newer beta next to the older release.
        readAll:async()=>{
          if(state.mode==='offline')throw Error('离线检查失败');
          return state.mode==='none'?[]:['1.0.0','2.0.0-beta.2'].map(published);
        },
        saveChannel:async value=>{state.saved.push(value);state.channel=value;},
        downloadInstaller:async(release,cache,progress,options)=>{
          state.progress=progress;progress({percent:25});await new Promise(resolve=>{state.finish=resolve;});
          return downloadReleaseInstaller(release,cache,progress,{...options,fetcher:async()=>new Response(bytes)});
        },
        openInstaller:async path=>{state.opened=path;return '';},
        createNativeUpdater:(_release,progress)=>({download:async()=>{progress({percent:50});await new Promise(resolve=>{state.finish=resolve;});},install(){state.installed++;}}),
        prepareRestart:async()=>{if(state.busy)throw Error('后台仍在处理其他操作，请稍后再重启安装');}
      });
      state.controller=controller;controller.subscribe(value=>contents.send('desktop:updates:changed',value));
      return controller;
    };
    state.reset();
    for(const [command,method] of [['status','snapshot'],['check','check'],['download','download'],['install','install']]){
      ipcMain.removeHandler('desktop:updates:'+command);
      ipcMain.handle('desktop:updates:'+command,event=>{
        const allowed=command==='status'?event.sender===contents && event.senderFrame===contents.mainFrame && isConsoleURL(event.senderFrame.url,origin):isUpdateSender(event,contents,origin);
        if(!allowed)throw Error('请在设置 → 更新中操作');return state.controller[method]();
      });
    }
    ipcMain.removeHandler('desktop:updates:respond');
    ipcMain.handle('desktop:updates:respond',(_event,...args)=>state.controller.respond(...args));
    ipcMain.removeHandler('desktop:updates:automatic');
    ipcMain.handle('desktop:updates:automatic',(event,value)=>{
      if(!isUpdateSender(event,contents,origin))throw Error('请在设置 → 更新中操作');return state.controller.setAutomaticUpdates(value);
    });
    ipcMain.removeHandler('desktop:updates:channel');
    ipcMain.handle('desktop:updates:channel',(event,value)=>{
      if(!isUpdateSender(event,contents,origin))throw Error('请在设置 → 更新中操作');return state.controller.setChannel(value);
    });
  },{moduleRoot,root,origin});
  await page.goto(origin+'/settings/updates');await page.locator('[data-app-version]').filter({hasText:'1.0.0-beta.1'}).waitFor();
  assert.equal(await page.locator('[data-settings-page="updates"]').innerText(),'更新');
  assert.equal(await page.locator('[data-settings-page="plugins"]').count(),0);
  await page.getByRole('heading',{name:'更新',level:3,exact:true}).waitFor();
  await page.getByRole('heading',{name:'应用',level:4,exact:true}).waitFor();
  assert.equal(await page.locator('[data-plugin-update-form],[data-check-plugin-updates]').count(),0,'update settings contain application controls only');
  assert.equal(await page.getByText('自动更新 Git 插件',{exact:true}).count(),0);
  assert.equal(await page.locator('[data-app-release]').count(),0);
  assert.equal(await page.locator('[data-app-github]').innerText(),'GitHub');
  assert.equal(await page.locator('[data-app-version]').evaluate(el=>el.parentElement.querySelector('[data-app-github]')?.textContent),'GitHub');
  assert.equal(await page.locator('[data-app-github]').getAttribute('href'),'https://github.com/dengdai68/Baton');
  assert.equal(await page.locator('[data-app-github].small-button').count(),0);
  const check=()=>page.getByRole('button',{name:'检查更新',exact:true}).click();
  for(const mode of ['beta','none','offline']){
    await desktop.evaluate((_electron,mode)=>{globalThis.batonUpdateFixture.mode=mode;},mode);await check();
    await page.locator('[data-app-update-status]').filter({hasText:mode==='offline'?'离线检查失败':mode==='none'?'尚未发布正式版':'没有可用'}).waitFor();
    assert.equal(await page.locator('[data-app-update-download]').isVisible(),false);evidence.cases.push(mode);
    assert.equal(await page.locator('[data-app-update-progress]').isVisible(),false);
  }
  // Channel: stable is the default; beta also offers the newer beta, and switching back hides it again.
  const channel=page.getByLabel('更新渠道',{exact:true});
  assert.equal(await channel.inputValue(),'stable');assert.equal(await channel.isEnabled(),true);
  assert.deepEqual(await channel.locator('option').allInnerTexts(),['稳定版（正式版）','Beta 版（测试版）']);
  await desktop.evaluate(()=>{globalThis.batonUpdateFixture.mode='beta';});
  await channel.selectOption('beta');
  await page.locator('[data-app-update-status]').filter({hasText:'发现测试版 2.0.0-beta.2'}).waitFor();
  assert.match(await page.locator('[data-app-version]').innerText(),/最新测试版 2\.0\.0-beta\.2/);
  assert.match(await page.locator('[data-app-update-note]').innerText(),/正式版和测试版|手动安装/);
  assert.equal(await page.locator('[data-app-update-download]').isVisible(),true);
  await page.screenshot({path:join(root,'beta-channel.png')});
  await channel.selectOption('stable');
  await page.locator('[data-app-update-status]').filter({hasText:'没有可用'}).waitFor();
  assert.equal(await page.locator('[data-app-update-download]').isVisible(),false,'back on stable the beta is not offered');
  assert.equal(await channel.inputValue(),'stable');
  assert.deepEqual(await desktop.evaluate(()=>globalThis.batonUpdateFixture.saved),['beta','stable']);evidence.cases.push('channel stable → beta → stable, saved in order');
  await desktop.evaluate(()=>{globalThis.batonUpdateFixture.mode='stable';});await check();
  await page.locator('[data-app-update-status]').filter({hasText:'发现正式版 1.0.0'}).waitFor();
  async function expandSidebar(){
    await desktop.evaluate(({BrowserWindow},origin)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin)).setContentSize(1320,760),origin);
    await page.waitForFunction(()=>innerWidth===1320);
    if(await page.evaluate(()=>document.documentElement.hasAttribute('data-sidebar-collapsed')))await page.locator('[data-toggle-sidebar]').click();
  }
  await expandSidebar();
  const reminder=page.locator('.app-update-notice');
  const entry=page.locator('.app-update-entry');
  assert.equal(await reminder.isVisible(),false);
  await page.locator('[data-view=tasks]').click();
  await desktop.evaluate(()=>globalThis.batonUpdateFixture.controller.check());
  assert.equal(await reminder.isVisible(),false);
  assert.equal(await entry.isVisible(),false);
  await page.goto(origin+'/settings/updates');
  await page.locator('[data-app-update-channel]').waitFor();
  assert.equal(await reminder.isVisible(),false);
  await page.getByRole('button',{name:'下载更新',exact:true}).waitFor();
  await page.getByRole('button',{name:'下载更新',exact:true}).click({noWaitAfter:true});
  await page.locator('progress:visible').waitFor();assert.equal(await page.locator('progress:visible').getAttribute('value'),'25');
  assert.equal(await page.locator('[data-app-update-percent]').innerText(),'25%');
  assert.equal(await page.locator('[data-app-update-note]').isVisible(),false,'downloading has no separate note box');
  await page.screenshot({path:join(root,'downloading.png')});
  await desktop.evaluate(()=>globalThis.batonUpdateFixture.finish());
  await page.getByRole('button',{name:'打开安装包',exact:true}).waitFor();
  assert.equal(await page.locator('[data-app-update-progress]').isVisible(),false);
  assert.equal(await page.locator('[data-app-update-note]').isVisible(),true);
  assert.equal(await reminder.isVisible(),false);
  await page.getByRole('button',{name:'打开安装包',exact:true}).click();
  const opened=await desktop.evaluate(()=>globalThis.batonUpdateFixture.opened);
  assert.equal(createHash('sha256').update(await readFile(opened)).digest('hex'),createHash('sha256').update('isolated fake DMG for update UI, never executed').digest('hex'));
  await page.locator('[data-view=tasks]').click();
  await expandSidebar();
  await reminder.getByText('查看更新').click();
  await page.locator('[data-app-update-channel]').waitFor();
  evidence.cases.push('verified manual download/open');
  await desktop.evaluate(()=>{const s=globalThis.batonUpdateFixture;s.native=true;s.reset();});
  await page.goto(origin+'/settings/updates');
  await check();
  await page.locator('[data-app-update-status]').filter({hasText:'发现正式版'}).waitFor();
  await automatic.check();
  await page.locator('[data-app-update-percent]').filter({hasText:'50%'}).waitFor();
  await page.locator('[data-view=tasks]').click();
  assert.equal(await reminder.isVisible(),false);
  assert.equal(await entry.isVisible(),false);
  await desktop.evaluate(()=>globalThis.batonUpdateFixture.finish());
  await expandSidebar();
  await reminder.getByText('重启更新').waitFor();
  for(const collapsed of [true,false]){
    if(await page.evaluate(()=>document.documentElement.hasAttribute('data-sidebar-collapsed'))!==collapsed)await page.locator('[data-toggle-sidebar]').click();
    await page.waitForTimeout(250);
    assert.equal(await reminder.isVisible(),!collapsed);
    assert.equal(await entry.isVisible(),collapsed);
    const bounds=await (collapsed?entry:reminder).boundingBox();
    const sidebar=await page.locator('.sidebar').boundingBox();
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=sidebar.width+1);
    if(collapsed) assert.equal(await entry.evaluate(el=>getComputedStyle(el,'::after').width),'7px');
    await page.screenshot({path:join(root,collapsed?'rail.png':'expanded.png'),clip:{x:0,y:Math.max(0,Math.floor(bounds.y)-60),width:360,height:Math.ceil(bounds.height)+188}});
  }
  await page.goto(origin+'/settings/appearance');
  await page.locator('[name=theme][value=dark]').check();
  await desktop.evaluate(({BrowserWindow},origin)=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin)).setContentSize(760,580),origin);
  await page.locator('[data-view=tasks]').click();
  await page.waitForFunction(()=>innerWidth===760 && document.documentElement.dataset.theme==='dark');
  await entry.waitFor();
  assert.equal(await reminder.isVisible(),false);
  const compact=await entry.boundingBox();
  assert.ok(compact.x>=0 && compact.x+compact.width<=60 && compact.y>0 && compact.y+compact.height<=580);
  await page.screenshot({path:join(root,'narrow-dark.png'),clip:{x:0,y:Math.floor(compact.y)-45,width:240,height:Math.ceil(compact.height)+155}});
  await entry.focus();
  await entry.press('Enter');
  await page.locator('[data-app-update-channel]').waitFor();
  assert.equal(await entry.isVisible(),false);
  await expandSidebar();
  await page.locator('[data-view=tasks]').click();
  await reminder.getByText('忽略').click();
  await reminder.waitFor({state:'hidden'});
  await desktop.evaluate(()=>globalThis.batonUpdateFixture.controller.check());
  assert.equal(await reminder.isVisible(),false);
  await page.goto(origin+'/settings/updates');
  await channel.selectOption('beta');
  await page.locator('[data-app-update-percent]').filter({hasText:'50%'}).waitFor();
  await page.locator('[data-view=tasks]').click();
  await expandSidebar();
  assert.equal(await reminder.isVisible(),false);
  assert.equal(await entry.isVisible(),false);
  await desktop.evaluate(()=>globalThis.batonUpdateFixture.finish());
  await reminder.getByText('重启更新').click();
  await reminder.getByText(/后台仍在处理其他操作/).waitFor();
  assert.equal(await desktop.evaluate(()=>globalThis.batonUpdateFixture.installed),0);
  await desktop.evaluate(()=>{globalThis.batonUpdateFixture.busy=false;});
  await reminder.getByText('重启更新').click();
  await page.waitForFunction(()=>document.querySelector('.app-update-notice strong')?.textContent==='正在重启安装…');
  assert.equal(await desktop.evaluate(()=>globalThis.batonUpdateFixture.installed),1);
  evidence.cases.push('automatic update toggle, ignore, next release, explicit restart, busy retry');
  await desktop.evaluate(()=>{const s=globalThis.batonUpdateFixture;s.installed=0;s.busy=true;s.channel='stable';s.automatic=false;s.reset();});
  await page.goto(origin+'/settings/updates');await check();
  await page.getByRole('button',{name:'下载更新',exact:true}).click({noWaitAfter:true});await page.locator('progress:visible').waitFor();
  assert.equal(await page.locator('[data-app-update-percent]').innerText(),'50%');
  await desktop.evaluate(()=>globalThis.batonUpdateFixture.finish());await page.getByRole('button',{name:'重启并安装',exact:true}).waitFor();
  await page.getByRole('button',{name:'重启并安装',exact:true}).click();await page.locator('[data-app-update-status]').filter({hasText:'后台仍在处理其他操作'}).waitFor();
  assert.equal(await desktop.evaluate(()=>globalThis.batonUpdateFixture.installed),0);
  await desktop.evaluate(()=>{globalThis.batonUpdateFixture.busy=false;});await page.getByRole('button',{name:'重启并安装',exact:true}).click();
  assert.equal(await desktop.evaluate(()=>globalThis.batonUpdateFixture.installed),1);evidence.cases.push('native adapter busy/idle');
  for(const theme of ['light','dark'])for(const width of [1320,760]){
    await page.goto(origin+'/settings/appearance');await page.locator(`[name=theme][value=${theme}]`).check();
    await desktop.evaluate(({BrowserWindow},{origin,width})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin)).setContentSize(width,760),{origin,width});
    await page.waitForFunction(width=>innerWidth===width,width);
    await desktop.evaluate(()=>{const s=globalThis.batonUpdateFixture;s.native=false;s.reset();});
    await page.goto(origin+'/settings/updates');await page.locator('[data-app-version]').filter({hasText:'1.0.0-beta.1'}).waitFor();
    await check();await page.getByRole('button',{name:'下载更新',exact:true}).click({noWaitAfter:true});
    await page.locator('[data-app-update-percent]').filter({hasText:'25%'}).waitFor();
    await desktop.evaluate(()=>globalThis.batonUpdateFixture.progress({percent:100}));
    await page.locator('[data-app-update-percent]').filter({hasText:'100%'}).waitFor();
    const layout=await page.locator('[data-app-update-progress]').evaluate(row=>{
      const bar=row.querySelector('progress').getBoundingClientRect(),percent=row.querySelector('[data-app-update-percent]').getBoundingClientRect(),bounds=row.getBoundingClientRect(),style=getComputedStyle(row);
      return {sameLine:Math.abs((bar.top+bar.height/2)-(percent.top+percent.height/2))<1,afterBar:percent.left>=bar.right,inside:percent.right<=bounds.right+1,border:style.borderTopWidth,background:style.backgroundColor};
    });
    assert.deepEqual(layout,{sameLine:true,afterBar:true,inside:true,border:'0px',background:'rgba(0, 0, 0, 0)'});
    assert.equal(await page.locator('[data-app-update-note]').isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:join(root,`${theme}-${width}-updates.png`)});evidence.cases.push(`${theme}-${width}`);
    await desktop.evaluate(()=>globalThis.batonUpdateFixture.finish());
    await page.getByRole('button',{name:'打开安装包',exact:true}).waitFor();
  }
  // Electron announces an update quit before window close, but app.before-quit
  // only follows later. The normal close preference must not intercept this.
  const prevented=await desktop.evaluate(({autoUpdater,BrowserWindow},origin)=>{
    const main=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(origin));
    let cancelled=false;
    autoUpdater.emit('before-quit-for-update');
    main.emit('close',{preventDefault(){cancelled=true;}});
    return cancelled;
  },origin);
  assert.equal(prevented,false);
  evidence.cases.push('native update bypasses ordinary close prompt');
  evidence.result='PASS';await writeFile(join(root,'evidence.json'),JSON.stringify(evidence,null,2));console.log('PASS application updates:',root);
}catch(error){console.error('Evidence:',root);throw error;}
finally{await desktop.close();}
