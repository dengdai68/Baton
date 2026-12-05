import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,lstat,rm,symlink,readlink,cp,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {storageBusinessRoot,storageDatabasePath,storageLocation,readStorageLocation,writeStorageLocation,runtimeStorageReferences,runtimeStoragePath,validateStorageDestination} from '../server/storage-layout.mjs';
import {desktopStoragePaths,defaultDesktopLocation} from '../apps/electron/runtime-paths.mjs';
import {createStore,clearWorkspaceHistory} from '../server/store.mjs';
import {relocateStorage} from '../apps/electron/storage-relocation.mjs';
import {readExtensionFile} from '../server/runtime/marketplace.mjs';

async function fixture(t){const root=await realpath(await mkdtemp(join(tmpdir(),'af-storage-layout-')));t.after(()=>rm(root,{recursive:true,force:true}));const source=join(root,'control'),target=join(root,'work');await mkdir(source,{mode:0o700});return{root,source,target};}
test('one current locator protocol rejects invalid roots and unsafe files',async t=>{
 const{source,target}=await fixture(t);const value={version:1,workspaceRoot:target,previousRuntimeRoots:[]};
 assert.deepEqual(await readStorageLocation(source,value),value);await writeStorageLocation(source,value);assert.deepEqual(await readStorageLocation(source,{}),value);assert.deepEqual(JSON.parse(await readFile(join(source,'storage.json'),'utf8')),value);assert.equal(storageBusinessRoot(target,'desktop-dev'),join(target,'records'));
 for(const invalid of [{...value,version:2},{...value,workspaceRoot:'/'},{...value,workspaceRoot:'relative'},{...value,previousRuntimeRoots:['/arbitrary']},{...value,unknown:true},{...value,businessRoot:join(target,'other')}])assert.throws(()=>storageLocation(invalid));
 const obsolete=JSON.stringify({...value,businessRoot:join(target,'wrong-records')});await writeFile(join(source,'storage.json'),obsolete,{mode:0o600});await assert.rejects(readStorageLocation(source,value),/businessRoot/);assert.equal(await readFile(join(source,'storage.json'),'utf8'),obsolete);
 await rm(join(source,'storage.json'));await symlink(join(source,'missing'),join(source,'storage.json'));await assert.rejects(readStorageLocation(source,value),/私有常规文件/);
});
test('address relocation changes owned runtime references only, preserving frozen input and prefix boundaries',()=>{
 const options={currentRoot:'/new/runtime-configs',previousRoots:['/old/runtime-configs']},old='/old/runtime-configs/plugin/x';
 const runtime={skillPaths:[old],pluginPaths:[old],mcpConfigPaths:[old],extensionManifest:[{path:old,sourceRoot:old,source:{url:old},sha256:'same'}],systemPrompt:old};const before=structuredClone(runtime),mapped=runtimeStorageReferences(runtime,options);
 assert.deepEqual(runtime,before);assert.equal(mapped.skillPaths[0],'/new/runtime-configs/plugin/x');assert.equal(mapped.extensionManifest[0].sha256,'same');assert.equal(mapped.extensionManifest[0].source.url,old);assert.equal(mapped.systemPrompt,old);
 assert.equal(runtimeStoragePath('/old/runtime-configs-foreign/file',options),'/old/runtime-configs-foreign/file');assert.equal(runtimeStoragePath('/old/elsewhere',options),'/old/elsewhere');
});
test('verified business relocation preserves bytes and symlinks while leaving configuration in place',async t=>{
 const{root,source,target}=await fixture(t);const runtime=join(source,'runtime-configs');await mkdir(join(runtime,'marketplace/mcp'),{recursive:true});await mkdir(join(source,'runs/run_one/traces/trace_one'),{recursive:true});
 const content='{"mcpServers":{}}',ref={path:join(runtime,'marketplace/mcp/mcp.json'),sha256:createHash('sha256').update(content).digest('hex'),kind:'mcp'};
 await writeFile(ref.path,content);await mkdir(join(source,'updates'));await writeFile(join(source,'updates/verified.dmg'),'verified cached installer');
 await mkdir(join(source,'.deleting/op_one'),{recursive:true});await writeFile(join(source,'.deleting/op_one/manifest.json'),'pending-delete-proof');
 await writeFile(join(source,'baton.sqlite'),'opaque database bytes');await writeFile(join(source,'auth.sqlite'),'unchanged authentication');await writeFile(join(runtime,'git-credentials.json'),'private authentication');await writeFile(join(source,'runs/run_one/traces/trace_one/prompt-snapshot.json'),'immutable original '+ref.path);
 const foreign=join(root,'foreign');await writeFile(foreign,'external credential untouched');await symlink(foreign,join(source,'runs/link'));
 await mkdir(join(source,'sqlite'),{mode:0o700});await writeFile(storageDatabasePath(source),'active business database');
 const moved=await relocateStorage({sourceRoot:source,controlRoot:source,workspaceRoot:target});
 assert.equal(await readFile(join(source,'baton.sqlite'),'utf8'),'opaque database bytes');
 await assert.rejects(lstat(join(storageBusinessRoot(target),'baton.sqlite')),{code:'ENOENT'});assert.equal(await readFile(join(storageBusinessRoot(moved.location.workspaceRoot),'.deleting/op_one/manifest.json'),'utf8'),'pending-delete-proof');
 assert.equal(await readFile(join(storageBusinessRoot(moved.location.workspaceRoot),'runs/run_one/traces/trace_one/prompt-snapshot.json'),'utf8'),'immutable original '+ref.path);
 assert.equal(await readlink(join(storageBusinessRoot(moved.location.workspaceRoot),'runs/link')),foreign);assert.equal(await readFile(foreign,'utf8'),'external credential untouched');
 assert.equal(await readFile(join(runtime,'git-credentials.json'),'utf8'),'private authentication');await assert.rejects(lstat(join(storageBusinessRoot(moved.location.workspaceRoot),'runtime-configs/git-credentials.json')),{code:'ENOENT'});
 const oldEnv={root:process.env.BATON_RUNTIME_CONFIG_ROOT,previous:process.env.BATON_RUNTIME_PREVIOUS_ROOTS};process.env.BATON_RUNTIME_CONFIG_ROOT=runtime;process.env.BATON_RUNTIME_PREVIOUS_ROOTS=JSON.stringify(moved.location.previousRuntimeRoots);
 try{assert.equal(await readExtensionFile(ref),content);}finally{for(const[key,value]of [['BATON_RUNTIME_CONFIG_ROOT',oldEnv.root],['BATON_RUNTIME_PREVIOUS_ROOTS',oldEnv.previous]])if(value===undefined)delete process.env[key];else process.env[key]=value;}
 assert.equal(await readFile(join(source,'updates/verified.dmg'),'utf8'),'verified cached installer');
 await moved.cleanup();await assert.rejects(lstat(join(source,'runs')),{code:'ENOENT'});
 assert.equal(await readFile(join(source,'baton.sqlite'),'utf8'),'opaque database bytes');
 assert.equal(await readFile(storageDatabasePath(source),'utf8'),'active business database');assert.equal(await readFile(join(source,'auth.sqlite'),'utf8'),'unchanged authentication');assert.equal(await readFile(foreign,'utf8'),'external credential untouched');
});
test('copy failure never switches locator or removes source, and source changes block cleanup',async t=>{
 const{source,target}=await fixture(t);await mkdir(join(source,'runs'));await writeFile(join(source,'runs/proof.txt'),'original');
 await assert.rejects(relocateStorage({sourceRoot:source,controlRoot:source,workspaceRoot:target,copy:async()=>{throw Object.assign(new Error('target disk full'),{code:'ENOSPC'});}}),{code:'ENOSPC'});
 assert.equal(await readFile(join(source,'runs/proof.txt'),'utf8'),'original');await assert.rejects(lstat(join(source,'storage.json')),{code:'ENOENT'});await assert.rejects(lstat(storageBusinessRoot(target)),{code:'ENOENT'});
 const moved=await relocateStorage({sourceRoot:source,controlRoot:source,workspaceRoot:target});await writeFile(join(source,'runs/proof.txt'),'external modification');await assert.rejects(moved.cleanup(),/已被修改/);assert.equal(await readFile(join(source,'runs/proof.txt'),'utf8'),'external modification');
});
test('occupied, nested, and linked targets refuse without overwriting another instance',async t=>{
 const{root,source,target}=await fixture(t);await mkdir(storageBusinessRoot(target),{recursive:true});await writeFile(join(storageBusinessRoot(target),'owner'),'other instance');
 await assert.rejects(validateStorageDestination({sourceRoot:source,workspaceRoot:target}),/已有实例/);assert.equal(await readFile(join(storageBusinessRoot(target),'owner'),'utf8'),'other instance');
 await assert.rejects(validateStorageDestination({sourceRoot:source,workspaceRoot:join(source,'nested')}),/相互嵌套/);
 const linked=join(root,'linked');await mkdir(linked);await symlink(source,join(linked,'records'));await assert.rejects(validateStorageDestination({sourceRoot:source,workspaceRoot:linked}),/真实文件夹/);
});


test('host paths derive Run Files from workspace and SQLite from private configuration roots',()=>{
 for(const instance of ['desktop','desktop-dev']){
  const controlRoot=join('/config',instance);
  const p=desktopStoragePaths(controlRoot,{workspaceRoot:'/work',instance});
  assert.equal(p.dataRoot,'/work/records');assert.equal(p.BATON_DB_PATH,join(controlRoot,'sqlite/baton.sqlite'));assert.equal(p.BATON_RUN_FILES_ROOT,'/work/records');assert.equal(p.BATON_AUTH_DB_PATH,join(controlRoot,'auth.sqlite'));
 }
 for(const packaged of [true,false]){
  const location=defaultDesktopLocation({home:'/fixture',packaged,controlRoot:'/override',env:{BATON_DESKTOP_DATA_ROOT:'/override'}});
  assert.equal(Object.hasOwn(location,'businessRoot'),false);assert.equal(location.workspaceRoot,packaged?'/fixture/.baton/workspace':'/fixture/.baton/workspace-dev');
 }
});

test('flat configuration permits dedicated default workspaces but still protects configuration resources',async t=>{
 const {root,source}=await fixture(t),control=join(root,'.baton');await mkdir(control,{mode:0o700});
 for(const name of ['workspace','workspace-dev','workspace/projects']){
  const target=join(control,name),result=await validateStorageDestination({sourceRoot:source,workspaceRoot:target,configurationRoot:control});assert.equal(result.workspaceRoot,target);
 }
 for(const target of [control,root,join(control,'credentials'),join(control,'browser'),join(control,'runtime-configs'),join(control,'other')])await assert.rejects(validateStorageDestination({sourceRoot:source,workspaceRoot:target,configurationRoot:control}),/私有配置/);
});

test('confirmed switch clears task and conversation history while retaining configuration',async t=>{
 const {source,target}=await fixture(t);
 const databasePath=storageDatabasePath(source), options={databasePath,workspaceRoot:target,configurationDirectory:source};
 const store=createStore(options);
 const role=store.createRole({name:'保留角色',prompt:'测试'});
 const worker=store.createAgent({name:'保留员工',roleIds:[role.id],systemPrompt:'测试'});
 const team=store.createTeam({name:'保留团队',memberAgentIds:[worker.id]});
 const input={title:'周期任务',objective:'测试',memberAgentIds:[worker.id,'system_project_manager'],managerAgentId:'system_project_manager'};
 const automation=store.saveAutomation({...input,cron:'0 9 * * *'});
 const triggered=store.triggerAutomation(automation.id);
 assert.ok(triggered.runId,triggered.reason);
 const ordinary=store.createTask(input);store.createRun(ordinary.id);
 const chat=store.openCommunication({kind:'agent',targetId:worker.id});
 store.sendCommunication(chat.id,{content:'旧消息',clientRequestId:'switch-test'});
 const workflowIds=store.listWorkflowTemplates().map(item=>item.id);
 const before=store.getBootstrap().installationId;
 store.close();
 clearWorkspaceHistory(databasePath,source);
 clearWorkspaceHistory(databasePath,source); // Restart before the locator was acknowledged.
 const fresh=createStore(options);
 try {
   const state=fresh.getBootstrap();
   assert.equal(state.installationId,before);
   assert.deepEqual(state.tasks,[]);assert.deepEqual(state.runs,[]);
   assert.deepEqual(fresh.listCommunications(),[]);
   assert.ok(state.agents.some(item=>item.id===worker.id));
   assert.ok(state.roles.some(item=>item.id===role.id));
   assert.ok(state.teams.some(item=>item.id===team.id));
   assert.deepEqual(state.workflowTemplates.map(item=>item.id),workflowIds);
   assert.equal(fresh.getAutomation(automation.id).cron,automation.cron);
   assert.equal(fresh.getAutomation(automation.id).latestTrigger,null);
   assert.equal(fresh.getAutomation(automation.id).latestExecution,null);
   assert.deepEqual(fresh.listAutomationTriggers(automation.id).items,[]);
   assert.ok(fresh.createTask(input).id);
 } finally {fresh.close();}
});
