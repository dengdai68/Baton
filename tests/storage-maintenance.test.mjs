import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fork, execFile } from 'node:child_process';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, statSync, utimesSync, symlinkSync } from 'node:fs';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { desktopServiceStoragePaths } from '../server/data-home.mjs';
import { desktopBrowserPaths } from '../apps/electron/runtime-paths.mjs';
import { provisionWorkspace } from '../server/workspace-config.mjs';
import { serviceIdentity } from '../server/relay-account.mjs';
import { createStore, clearWorkspaceHistory } from '../server/store.mjs';
import { storageWorker, cleanRequest } from '../server/storage-maintenance.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { createAuth } from '../server/auth.mjs';
import { run as runCli } from '../cli/main.mjs';

// Each test owns both the instance and all of its filesystem contents.
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'baton-storage-usage-'));
  const paths = desktopServiceStoragePaths({home,env:{}});
  const opts = {databasePath:paths.databasePath,workspaceRoot:paths.workspaceRoot,configurationDirectory:paths.controlRoot};
  const log = {directory:join(paths.controlRoot,'logs'),filePath:join(paths.controlRoot,'logs',logFile(0))};
  const cleanup = [];
  t.after(async () => {
    try { for (const release of cleanup.reverse()) await release(); }
    finally { rmSync(home,{recursive:true,force:true}); }
  });
  mkdirSync(paths.controlRoot,{mode:0o700});
  createStore(opts).close();
  return {home,paths,opts,log,cleanup};
}

// Create one fixture file and its parents.
function put(path, value) {
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  writeFileSync(path,value,{mode:0o600});
}

// Seed historic rows using the current persistence representation.
function seed(path, entries) {
  const db = new DatabaseSync(path);
  try {
    const insert = db.prepare('INSERT INTO workspace_entities VALUES(?,?,?,?)');
    for (const [i,[collection,row]] of entries.entries()) {
      db.prepare('INSERT OR IGNORE INTO workspace_entity_collections VALUES(?)').run(collection);
      insert.run(collection,row.id,1000+i,JSON.stringify(row));
    }
  } finally { db.close(); }
}

// Match the diagnostic writer's filename convention.
function logFile(part, pid = 9999999) { return `2025-01-01T00-00-00-000Z-${pid}-12345678-${part}.jsonl`; }

test('storage counts managed files, hidden snapshots, logs and unknown directories without following links',async t => {
  const {paths,home,log} = fixture(t);
  const dir = join(paths.runFilesRoot,'runs/r/traces/t/workspace');
  put(join(dir,'report'),'report'); put(join(dir,'venv/lib'),'hidden!');
  put(join(paths.runFilesRoot,'communications/c/message'),'chat');
  put(join(paths.controlRoot,'recovery-test/kept'),'unknown'); put(join(paths.controlRoot,'browser/cache'),'chromium');
  symlinkSync(home,join(paths.controlRoot,'recovery-test/link'));
  seed(paths.databasePath,['venv/lib','report'].map(name => ['artifacts',{id:name,runId:'r',traceId:'t',name,storagePath:'runs/r/traces/t/workspace/'+name}]));
  const old = new Date(Date.now() - 10*86400000);
  for (const [name,value,age] of [[logFile(0),'current',old],[logFile(1),'old',old],[logFile(2),'recent',new Date()],[logFile(0,process.pid),'live',old],['unknown.log','other',old]]) {
    const path = join(log.directory,name); put(path,value); utimesSync(path,age,age);
  }
  const result = await storageWorker(paths,log), rows = Object.fromEntries(result.items.map(i => [i.id,i]));
  assert.ok(result.items.every(row => row.computedAt === result.computedAt && Number.isSafeInteger(row.bytes) && Number.isSafeInteger(row.reclaimableBytes)));
  assert.deepEqual([rows.records.bytes,rows.runs.bytes,rows.communications.bytes,rows['hidden-artifacts'].reclaimableBytes],[17,13,4,7]);
  assert.deepEqual([rows.logs.bytes,rows.logs.fileCount,rows.logs.reclaimableBytes],[25,5,3]);
  assert.deepEqual([rows.unknown.name,rows.unknown.path,rows.unknown.bytes,rows.browser.bytes],['recovery-test',join(paths.controlRoot,'recovery-test'),7,8]);
  assert.equal(rows.history.bytes,0);
  const cleaned = await storageWorker(paths,log,'logs');
  assert.deepEqual(cleaned,{target:'logs',freedBytes:3,details:{count:1,olderThanDays:7}});
  for (const path of [log.filePath,join(log.directory,logFile(0,process.pid)),join(log.directory,'unknown.log'),join(rows.unknown.path,'kept')]) assert.ok(existsSync(path));
  for (const invalid of [{target:'browser'},{target:'logs',olderThanDays:0},{target:'database',olderThanDays:7},{target:'extensions',path:home}]) assert.throws(()=>cleanRequest(invalid));
  t.diagnostic(`records=${rows.records.bytes}, hidden=7, logs=${rows.logs.fileCount}, freed=${cleaned.freedBytes}`);
});

test('only recovery-test is unknown among current, generated and legacy configuration directories', async t => {
  const {paths,log} = fixture(t);
  const root = paths.controlRoot;
  const browser = desktopBrowserPaths(root);
  put(join(browser.userData,'cache'),'browser');
  put(join(browser.crashDumps,'dump'),'dump');
  put(join(browser.logs,'log'),'app log');
  for (const name of ['credentials','desktop-dev','logs','runtime-configs','sqlite','updates','workspace','workspace-dev','desktop','baton-runs','recovery-test']) {
    put(join(root,name,'fixture'),name);
  }
  provisionWorkspace(root,{mode:'local',origin:'http://127.0.0.1',port:9582});
  serviceIdentity(root);
  mkdtempSync(join(root,'.relay-key-'));
  symlinkSync(root,join(browser.logs,'link'));
  const {items} = await storageWorker(paths,log);
  assert.deepEqual(items.filter(row => row.id === 'unknown').map(row => row.name),['recovery-test']);
  for (const [id,name] of [['legacy-config','desktop'],['legacy-run-files','baton-runs']]) {
    const row = items.find(row => row.id === id);
    assert.deepEqual([row.name,row.path,row.bytes,row.reclaimableBytes],[name,join(root,name),name.length,0]);
    assert.throws(() => cleanRequest({target:id}));
  }
  const diagnostics = items.find(row => row.id === 'desktop-diagnostics');
  assert.deepEqual([diagnostics.bytes,diagnostics.reclaimableBytes],[11,0]);
  assert.throws(() => cleanRequest({target:diagnostics.id}));
  t.diagnostic('only recovery-test unknown, desktop diagnostics 11 bytes, both legacy directories read-only');
});

test('configured paths take precedence and unrelated lookalikes remain unknown', async t => {
  const {paths,log} = fixture(t);
  const root = paths.controlRoot;
  paths.credentialsRoot = join(root,'custom','credentials');
  paths.authDatabasePath = join(root,'custom-auth','auth.sqlite');
  paths.runFilesRoot = join(root,'baton-runs');
  for (const path of [paths.credentialsRoot,dirname(paths.authDatabasePath),paths.runFilesRoot]) mkdirSync(path,{recursive:true});
  const unrelated = ['.relay-key-','desktop-backup','relay-identity-old','workspace-tls','workspace-tls-'];
  for (const name of unrelated) mkdirSync(join(root,name));
  symlinkSync(root,join(root,'desktop'));
  symlinkSync(root,join(root,'crash-dumps'));
  put(join(root,'electron-logs'),'ordinary file');
  const {items} = await storageWorker(paths,log);
  assert.deepEqual(items.filter(row => row.id === 'unknown').map(row => row.name),unrelated);
  assert.equal(items.find(row => row.id === 'desktop-diagnostics').bytes,0);
  assert.ok(!items.some(row => row.id.startsWith('legacy-')));
  t.diagnostic('active overrides and symlink excluded, five similar names remain unknown');
});

test('explicit database compaction converts legacy databases and reclaims their free pages and WAL',async t => {
  const {paths,log,opts,cleanup} = fixture(t);
  const open = [paths.databasePath,paths.databasePath+'.history.sqlite'].map(path => new DatabaseSync(path));
  cleanup.push(() => open.forEach(db => db.close()));
  for (const db of open) {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA auto_vacuum=NONE; VACUUM; CREATE TABLE padding(payload BLOB); INSERT INTO padding VALUES(zeroblob(4194304)); DELETE FROM padding');
  }
  const {items} = await storageWorker(paths,log);
  for (const id of ['database','history']) {
    const row = items.find(item => item.id === id);
    assert.equal(row.reclaimableBytes,row.pageSize * row.freelistCount);
    assert.ok(row.reclaimableBytes >= 4000000 && row.pageCount >= row.freelistCount);
    assert.equal(row.bytes,row.fileBytes + row.walBytes); assert.ok(row.walBytes > 0);
  }
  const store = createStore(opts); cleanup.push(() => store.close());
  assert.throws(() => store.transaction(() => store.compactStorageDatabases()),/事务尚未结束/);
  const result = store.compactStorageDatabases();
  assert.ok(result.freedBytes > 8000000);
  for (const [i,db] of open.entries()) {
    db.prepare('SELECT count(*) FROM padding').get(); // Re-read schema changed by the service connection.
    assert.equal(db.prepare('PRAGMA auto_vacuum').get().auto_vacuum,2);
    assert.equal(db.prepare('PRAGMA freelist_count').get().freelist_count,0);
    assert.ok(result.details.databases[i].bytes < 1000000);
  }
  t.diagnostic(`SQLite freed=${result.freedBytes}, both databases use INCREMENTAL`);
});

test('extension reclamation respects the catalog, employees, roles, resumable snapshots and MCP dependencies',async t => {
  const {paths,opts,log} = fixture(t);
  const [current,employee,role,task,run,pending,dependency,stale,standalone] = Array.from({length:9},()=>randomUUID());
  const batch = join(paths.runtimeConfigRoot,'installed-plugins',randomUUID());
  const entries = [current,employee,role,task,run,pending,dependency,stale].map(id => ({id,kind:id === current ? 'mcp':'plugin'}));
  for (const entry of entries) {
    const path = join(batch,entry.kind === 'mcp' ? 'mcps' : 'plugins',entry.id);
    put(join(path,'entry.json'),JSON.stringify({...entry,protocol:3}));
    if (entry.kind === 'mcp') put(join(path,'mcp.json'),JSON.stringify({mcpServers:{tool:{command:join(batch,'plugins',dependency,'bin')}}}));
  }
  put(join(batch,'batch.json'),JSON.stringify({protocol:3,entries}));
  const mcp = join(paths.runtimeConfigRoot,'marketplace',standalone);
  put(join(mcp,'entry.json'),JSON.stringify({id:standalone,kind:'mcp',protocol:2}));
  const store = createStore(opts);
  store.registerExtensions([{id:current,kind:'mcp',name:'Current'},{id:stale,kind:'plugin',name:'Removed'}].map(item => ({...item,createdAt:'2026-01-01',providers:[]})));
  store.removeExtension({id:stale,kind:'plugin',name:'Removed'});
  store.close();
  const runtime = id => ({extensionSelection:{pluginIds:[id],mcpIds:[]}});
  seed(paths.databasePath,[
    ['agents',{id:'inactive',status:'inactive',runtime:runtime(employee)}], ['roles',{id:'role',...runtime(role)}],
    ['tasks',{id:'draft',status:'backlog',memberSnapshots:[{runtime:runtime(task)}]}],
    ['runs',{id:'paused',status:'paused',participants:[{runtime:{extensionManifest:[{id:run}]}}]}],
    ['tasks',{id:'done',status:'done',managerRuntime:runtime(stale)}], ['runs',{id:'cancelled',status:'cancelled',manager:{runtime:runtime(standalone)}}],
    ['communicationDeliveries',{id:'queued',status:'queued',agentSnapshot:{runtime:runtime(pending)}}],
    ['agents',{id:'deleted',status:'deleted',runtime:runtime(stale)}]
  ]);
  const before = (await storageWorker(paths,log)).items.find(i => i.id === 'extensions');
  const result = await storageWorker(paths,log,'extensions');
  assert.equal(result.details.count,2); assert.equal(result.freedBytes,before.reclaimableBytes);
  assert.deepEqual(JSON.parse(readFileSync(join(batch,'batch.json'))).entries,entries.filter(item => item.id !== stale));
  for (const key of [employee,role,task,run,pending,dependency]) assert.ok(existsSync(join(batch,'plugins',key)));
  assert.ok(existsSync(join(batch,'mcps',current))); assert.ok(!existsSync(join(batch,'plugins',stale))); assert.ok(!existsSync(mcp));
  assert.equal((await storageWorker(paths,log,'extensions')).freedBytes,0);
  const residual = join(batch,'plugins','.purge-'+stale,'incomplete');
  put(residual,'leftover');
  assert.equal((await storageWorker(paths,log,'extensions')).freedBytes,8);
  assert.ok(!existsSync(residual));
  t.diagnostic(`retained 7 versions, removed 2 copies, freed=${result.freedBytes}`);
});

// Start a loopback-only service using an existing isolated business database.
async function service({paths,home,log,cleanup}) {
  const password = randomBytes(24).toString('hex');
  const auth = createAuth({databasePath:paths.authDatabasePath});
  await auth.setAdministrator('fixture',password); auth.close();
  const child = fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','ignore','ipc'],env:{...process.env,
    HOME:home,BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:randomBytes(32).toString('hex'),BATON_LOG_DIR:log.directory,
    BATON_DESKTOP_CONTROL_ROOT:paths.controlRoot,BATON_WORKSPACE_ROOT:paths.workspaceRoot,BATON_DB_PATH:paths.databasePath,BATON_AUTH_DB_PATH:paths.authDatabasePath}});
  cleanup.push(async () => { if (child.exitCode === null && child.signalCode === null) { const exit = once(child,'exit'); child.kill(); await exit; } });
  const [ready] = await once(child,'message',{signal:AbortSignal.timeout(30000)});
  const origin = 'http://127.0.0.1:'+ready.port;
  const endpoint = join(home,'endpoint.json'), session = join(home,'session.json');
  put(endpoint,JSON.stringify({origin,instanceId:ready.instanceId}));
  const cli = async (args,stdin) => {
    args = [...args,'--endpoint-file',endpoint,'--session-file',session];
    if (!stdin) {
      try { return {code:0,...await promisify(execFile)(process.execPath,['cli/main.mjs',...args],{env:{...process.env,HOME:home}})}; }
      catch (error) { return {code:error.code,stdout:error.stdout,stderr:error.stderr}; }
    }
    let stdout = '',stderr = '';
    const code = await runCli(args,{home,stdin,write:s=>{stdout+=s;},writeError:s=>{stderr+=s;}});
    return {code,stdout,stderr};
  };
  const {Readable} = await import('node:stream');
  assert.equal((await cli(['auth','login','--username','fixture','--password-stdin'],Readable.from([password]))).code,0);
  const {cookie} = JSON.parse(readFileSync(session));
  const api = (path,body) => fetch(origin+path,{method:body?'POST':'GET',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:body && JSON.stringify(body)});
  return {cli,api,origin};
}

test('authenticated cleanup preserves visible files and reports purged snapshot contents through HTTP and CLI',async t => {
  const f = fixture(t), base = 'runs/r/traces/t/workspace/';
  const records = [['hidden','venv/code'],['visible','report'],['shared','venv/shared'],['linked','venv/link/code']];
  for (const name of ['venv/code','report']) put(join(f.paths.runFilesRoot,base,name),name);
  symlinkSync(f.home,join(f.paths.runFilesRoot,base,'venv/link'));
  put(join(f.home,'code'),'external');
  seed(f.paths.databasePath,records.map(([id,name]) => {
    const content = id === 'shared' ? 'report' : name;
    return ['artifacts',{id,runId:'r',traceId:'t',name,storagePath:base+content,bytes:content.length,sha256:createHash('sha256').update(content).digest('hex')}];
  }));
  put(join(f.paths.controlRoot,'desktop/previous'),'legacy');
  put(join(f.paths.controlRoot,'crash-dumps/report'),'dump');
  put(join(f.paths.controlRoot,'recovery-test/data'),'user data');
  const {cli,api,origin} = await service(f);
  assert.equal((await (await api('/api/health')).json()).service,'baton-control-plane');
  assert.equal((await fetch(origin+'/api/settings/storage')).status,401);
  assert.equal((await fetch(origin+'/api/settings/storage/clean',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'})).status,401);
  const schema = JSON.parse((await cli(['schema','storage','clean','--json'])).stdout).data;
  assert.equal(schema.path,'/api/settings/storage/clean'); assert.deepEqual(schema.schema.required,['target']);
  assert.match((await cli(['storage','clean','--help'])).stdout,/--older-than-days/);
  const usage = await cli(['storage','usage','--json']);
  assert.equal(usage.code,0,usage.stderr+usage.stdout);
  const {items} = JSON.parse(usage.stdout).data;
  assert.equal(items.find(i => i.id === 'hidden-artifacts').bytes,9);
  assert.deepEqual(items.filter(i => i.id === 'unknown').map(i => i.name),['recovery-test']);
  assert.equal(items.find(i => i.id === 'legacy-config').name,'desktop');
  assert.equal(items.find(i => i.id === 'desktop-diagnostics').reclaimableBytes,0);
  const readable = (await cli(['storage','usage'])).stdout;
  assert.match(readable,/旧版配置目录 .*\/desktop  占用 6  可回收 0/);
  assert.match(readable,/桌面日志与崩溃转储  占用 4  可回收 0/);
  assert.match(readable,/未识别目录 .*\/recovery-test/);
  assert.equal((await api('/api/settings/storage/clean',{target:'legacy-config'})).status,400);
  assert.match((await cli(['storage','clean','--target','hidden-artifacts'])).stderr,/--yes/);
  assert.ok(existsSync(join(f.paths.runFilesRoot,base,'venv/code')));
  const done = await cli(['storage','clean','--target','hidden-artifacts','--yes','--json']);
  assert.equal(done.code,0,done.stdout);
  assert.equal(JSON.parse(done.stdout).data.freedBytes,9);
  const db = new DatabaseSync(f.paths.databasePath,{readOnly:true});
  try {
    const rows = db.prepare("SELECT value_json FROM workspace_entities WHERE collection='artifacts'").all().map(x=>JSON.parse(x.value_json));
    assert.equal(rows.length,4);
    const marked = rows.filter(row=>row.contentPurgedAt);
    assert.deepEqual(marked.map(row=>[row.id,row.contentPurgeReason]),[['hidden','hidden-artifacts']]);
    const files = createRunFiles({root:f.paths.runFilesRoot});
    await assert.rejects(files.readArtifactBytes(marked[0].storagePath,{expected:marked[0]}),/内容已在存储清理中移除/);
  } finally { db.close(); }
  for (const suffix of ['content','raw']) {
    const response = await api('/api/runs/r/artifacts/hidden/'+suffix);
    assert.equal((await response.json()).error,'内容已在存储清理中移除');
  }
  assert.equal((await (await api('/api/runs/r/artifacts/visible/content')).json()).content,'report');
  assert.equal(readFileSync(join(f.paths.runFilesRoot,base,'report'),'utf8'),'report');
  assert.equal(readFileSync(join(f.home,'code'),'utf8'),'external');
  assert.ok(!existsSync(join(f.paths.runFilesRoot,base,'venv/code')));
  assert.match((await cli(['storage','clean','--target','logs','--older-than-days','3','--yes'])).stdout,/已释放/);
  assert.equal((await api('/api/settings/storage/clean',{target:'logs',olderThanDays:-1})).status,400);
  t.diagnostic('HTTP unauthenticated=401, CLI confirmation guarded, 9 bytes removed, four metadata rows retained');
});

test('claimed work blocks every cleanup target at the HTTP boundary',async t => {
  const f = fixture(t);
  seed(f.paths.databasePath,[['dispatches',{id:'claimed',runId:'fixture',status:'claimed'}]]);
  const {api} = await service(f);
  for (const target of ['database','extensions','hidden-artifacts','logs']) {
    const res = await api('/api/settings/storage/clean',{target});
    assert.equal(res.status,409); assert.match((await res.json()).error,/任务投递正在执行/);
  }
  t.diagnostic('four cleanup actions rejected with HTTP 409');
});

test('running replies and automations block maintenance while waiting manual tasks stay resumable', t => {
  for (const [rows,expected] of [
    [[['communicationDeliveries',{id:'reply',status:'running'}]],'沟通成员正在回复，请稍后清理'],
    [[['tasks',{id:'auto',kind:'automation'}],['runs',{id:'round',taskId:'auto',status:'review'}]],'自动化正在执行，请稍后清理'],
    [[['tasks',{id:'manual',kind:'manual'}],['runs',{id:'waiting',taskId:'manual',status:'awaiting_human'}]],null]
  ]) {
    const f = fixture(t); seed(f.paths.databasePath,rows);
    const store = createStore(f.opts);
    try { assert.equal(store.storageCleanupBlock(),expected); } finally { store.close(); }
  }
  t.diagnostic('running reply and automation blocked, idle manual clarification allowed');
});

test('clearing workspace history returns incremental free pages after the deletion commits',t => {
  const {paths} = fixture(t);
  const payload = 'history'.repeat(1200);
  seed(paths.databasePath,Array.from({length:180},(_,i)=>['artifacts',{id:'a'+i,runId:'r',name:'cache/'+i,payload}]));
  const before = statSync(paths.databasePath).size;
  clearWorkspaceHistory(paths.databasePath,paths.controlRoot);
  const after = statSync(paths.databasePath).size;
  assert.ok(before-after > 1000000);
  t.diagnostic(`bulk history removal: ${before} -> ${after} bytes`);
});
