// The service owns the maintenance lease. Its worker walks only managed roots,
// leaving the HTTP event loop available even with large SQLite or file inventories.
import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { lstatSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync, rmdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createConfigurationStore } from './configuration-store.mjs';
import { installVisibleArtifactView, storageDatabaseExists } from './persistence.mjs';
import { configDirs, configDirPrefixes, legacyConfigDirs } from './storage-layout.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const versionId = new RegExp('^' + uuid + '$');
const retiredId = new RegExp('^\\.purge-(' + uuid + ')$');
const logName = /^(\d{4}-\d\d-\d\dT[\dTZ-]+-(\d+)-[a-f0-9]{8})-(\d+)\.jsonl$/;
const targets = ['database','extensions','hidden-artifacts','logs'];

// Reject ambiguous requests before obtaining a maintenance lease.
export function cleanRequest(input) {
  if (!input || !targets.includes(input.target) || Object.keys(input).some(key => !['target','olderThanDays'].includes(key))) {
    throw Error('请选择有效的存储清理项目');
  }
  if ('olderThanDays' in input && (input.target !== 'logs' || !Number.isSafeInteger(input.olderThanDays) || input.olderThanDays < 1)) {
    throw Error('日志保留天数必须为正整数，且仅适用于日志清理');
  }
  return input;
}

// The worker reports only public figures (or internal IDs to the Store).
export function storageWorker(paths, log, operation = 'usage', olderThanDays = 7) {
  return new Promise((accept, reject) => {
    const worker = new Worker(new URL(import.meta.url), {workerData:{paths, log, operation, olderThanDays}});
    worker.once('message', accept);
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(Error('存储统计或清理未完成')); });
  });
}

// A disappearing file during a scan contributes zero. Permission errors propagate.
function info(path) { return lstatSync(path, {throwIfNoEntry:false}); }
// Never enumerate through a symbolic link.
function names(path) { return info(path)?.isDirectory() ? readdirSync(path) : []; }
// Size one regular file without following its target.
function fileBytes(path) { const stat = info(path); return stat?.isFile() ? stat.size : 0; }

// Count regular files without entering links, including links at a scan root.
function measure(path) {
  let bytes = 0, fileCount = 0;
  const pending = [path];
  while (pending.length) {
    const next = pending.pop(), stat = info(next);
    if (stat?.isDirectory()) for (const child of names(next)) pending.push(join(next,child));
    else if (stat?.isFile()) { bytes += stat.size; ++fileCount; }
  }
  return {bytes, fileCount};
}

// A named configuration directory contributes nothing if replaced by a file or link.
function directoryUsage(root, name) {
  const path = join(root,name);
  return info(path)?.isDirectory() ? measure(path) : {bytes:0,fileCount:0};
}

// SQLite measurements include the WAL, which a successful checkpoint truncates.
function databaseItem(path) {
  const empty = {bytes:0, reclaimableBytes:0, fileBytes:0, walBytes:0, pageCount:0, freelistCount:0, pageSize:0};
  if (!storageDatabaseExists(path)) return empty;
  const db = new DatabaseSync(path, {readOnly:true});
  try {
    const pageCount = db.prepare('PRAGMA page_count').get().page_count;
    const freelistCount = db.prepare('PRAGMA freelist_count').get().freelist_count;
    const pageSize = db.prepare('PRAGMA page_size').get().page_size;
    const mainBytes = fileBytes(path), walBytes = fileBytes(path+'-wal');
    return {bytes:mainBytes+walBytes, reclaimableBytes:freelistCount * pageSize, fileBytes:mainBytes, walBytes,
      pageCount, freelistCount, pageSize};
  } finally { db.close(); }
}

// Frozen references and MCP commands may point into another managed installation.
function retainPaths(keep, value) {
  const managed = new RegExp('/(?:installed-plugins|marketplace)/(' + uuid + ')(?:/(?:plugins|mcps)/(' + uuid + '))?', 'g');
  for (const match of value.matchAll(managed)) keep.add(match[2] || match[1]);
}

// Load only snapshots that can still execute, including frozen manager overrides.
function retainedVersions(db, paths) {
  const catalog = createConfigurationStore({directory:paths.controlRoot, databasePath:paths.databasePath, readOnly:true});
  if (!catalog.initialized()) throw Error('扩展目录元数据不可读取');
  const keep = new Set(catalog.values().extensionCatalog?.filter(item => !item.deletedAt).map(item => item.id));
  const retain = runtime => {
    const selection = runtime?.extensionSelection;
    for (const id of [...selection?.pluginIds || [], ...selection?.mcpIds || [], ...selection?.skillIds || []]) keep.add(id);
    for (const ref of runtime?.extensionManifest || []) {
      keep.add(ref.id);
      for (const path of [ref.path,ref.sourceRoot,ref.resourceRoot]) if (path) retainPaths(keep,path);
    }
    for (const path of [...runtime?.pluginPaths || [],...runtime?.mcpConfigPaths || [],...runtime?.skillPaths || []]) retainPaths(keep,path);
  };
  for (const {collection,value_json} of db.prepare(`SELECT collection,value_json FROM workspace_entities WHERE
    (collection='agents' AND json_extract(value_json,'$.status') IS NOT 'deleted') OR collection='roles'
    OR (collection='tasks' AND json_extract(value_json,'$.status') NOT IN ('done','cancelled'))
    OR (collection='communicationDeliveries' AND json_extract(value_json,'$.status') IN ('queued','claimed','running'))
    OR (collection='runs' AND json_extract(value_json,'$.status') NOT IN ('completed','cancelled'))`).iterate()) {
    const row = JSON.parse(value_json);
    if (collection === 'agents') retain(row.runtime);
    if (collection === 'communicationDeliveries') retain(row.agentSnapshot?.runtime);
    if (collection === 'roles') { retain(row); Object.values(row.extensionBindings || {}).forEach(retain); }
    if (collection === 'tasks') {
      retain(row.managerRuntime); retain(row.managerSnapshot?.runtime);
      for (const member of row.memberSnapshots || []) retain(member.runtime);
    }
    if (collection === 'runs') {
      retain(row.manager?.runtime);
      for (const member of row.participants || []) retain(member.runtime);
    }
  }
  return keep;
}

// Only trust recognizable installation metadata under real managed directories.
function readMetadata(path) {
  const stat = info(path);
  if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) throw Error('扩展安装元数据无效');
  return JSON.parse(readFileSync(path,'utf8'));
}

// Inventory known standalone versions, batch entries and interrupted removals.
function installedCopies(plugins, market) {
  const copies = [], batches = [], retired = [];
  // A retired directory was atomically detached after its inventory was published.
  const versions = directory => names(directory).filter(name => {
    const id = retiredId.exec(name)?.[1], path = join(directory,name);
    if (id && info(path)?.isDirectory()) retired.push({id,path,retired:true});
    return versionId.test(name);
  });
  // Register only the identity owned by this exact version directory.
  const register = (path, id, kind, entry = readMetadata(join(path,'entry.json'))) => {
    if (!info(path)?.isDirectory()) throw Error('扩展安装目录无效');
    if (entry.id !== id || entry.kind !== kind || ![2,3].includes(entry.protocol)) throw Error('扩展安装元数据无效');
    copies.push({path,id,kind});
  };
  for (const directory of [plugins,market]) for (const id of versions(directory)) {
    const path = join(directory,id);
    if (!info(path)?.isDirectory()) continue;
    const manifest = join(path,'batch.json');
    if (directory === plugins && info(manifest)) {
      const record = readMetadata(manifest);
      if (record.protocol !== 3 || !Array.isArray(record.entries)) throw Error('插件安装批次无效');
      for (const entry of record.entries) {
        if (!versionId.test(entry.id) || !['plugin','mcp'].includes(entry.kind)) throw Error('插件安装批次无效');
      }
      const batch = {path,manifest,record};
      batches.push(batch);
      for (const [kind,folder] of [['plugin','plugins'],['mcp','mcps']]) {
        const group = join(path,folder);
        if (info(group) && !info(group).isDirectory()) throw Error('扩展安装目录无效');
        for (const key of versions(group)) register(join(group,key),key,kind);
      }
    } else if (info(join(path,'entry.json'))) {
      const kind = directory === plugins ? 'plugin' : 'mcp';
      const entry = readMetadata(join(path,'entry.json'));
      if (entry.kind === kind) register(path,id,kind,entry);
    }
  }
  return {copies,batches,retired};
}

// Reconcile standalone installations and independently selectable entries within batches.
function extensions(paths, db, clean) {
  const root = paths.runtimeConfigRoot;
  if (info(root) && !info(root).isDirectory()) throw Error('扩展安装目录无效');
  const plugins = join(root,'installed-plugins'), market = join(root,'marketplace');
  const total = () => measure(plugins).bytes + measure(market).bytes;
  if (!db) return {bytes:total(),reclaimableBytes:0};
  const keep = retainedVersions(db,paths), {copies,batches,retired} = installedCopies(plugins,market);
  // A separately edited MCP may still launch code from another installed copy.
  const mcps = new Map(copies.filter(item => item.kind === 'mcp').map(item => [item.id,item]));
  for (const id of keep) {
    const mcp = mcps.get(id);
    if (!mcp) continue;
    const config = JSON.stringify(readMetadata(join(mcp.path,'mcp.json')));
    retainPaths(keep,config);
  }
  const stale = [...copies,...retired].filter(item => !keep.has(item.id));
  const bytes = total(), stalePaths = new Set(stale.map(item => item.path));
  let reclaimableBytes = stale.reduce((sum,item) => sum + measure(item.path).bytes,0);
  for (const batch of batches) {
    const entries = batch.record.entries.filter(entry => keep.has(entry.id));
    const changed = entries.length !== batch.record.entries.length;
    const next = JSON.stringify({...batch.record,entries});
    // Unknown files within a managed batch keep its (possibly empty) manifest.
    const emptyAfter = !entries.length && names(batch.path).every(name => name === 'batch.json' || (
      ['plugins','mcps'].includes(name) && names(join(batch.path,name)).every(key => stalePaths.has(join(batch.path,name,key)))
    ));
    if (emptyAfter) reclaimableBytes += fileBytes(batch.manifest);
    else if (changed) reclaimableBytes += fileBytes(batch.manifest) - Buffer.byteLength(next);
    if (clean && changed) {
      // Publish the reduced inventory before deleting bytes. An interrupted cleanup
      // can rediscover unlisted copies from their own entry metadata on retry.
      const temporary = batch.manifest + '.' + randomUUID();
      try { writeFileSync(temporary,next,{flag:'wx',mode:0o600}); renameSync(temporary,batch.manifest); }
      finally { rmSync(temporary,{force:true}); }
    }
  }
  if (clean) {
    for (const item of stale) {
      const path = item.retired ? item.path : join(dirname(item.path),'.purge-'+item.id);
      if (!item.retired) renameSync(item.path,path);
      rmSync(path,{recursive:true});
    }
    for (const batch of batches) if (!batch.record.entries.some(item => keep.has(item.id))) {
      for (const folder of ['mcps','plugins']) {
        const path = join(batch.path,folder);
        if (info(path)?.isDirectory() && !names(path).length) rmdirSync(path);
      }
      if (names(batch.path).every(name => name === 'batch.json')) { unlinkSync(batch.manifest); rmdirSync(batch.path); }
    }
  }
  return {bytes,reclaimableBytes,freedBytes:clean ? Math.max(0,bytes-total()) : 0, count:stale.length};
}

// Accept only trace output/workspace snapshot paths and never traverse a linked parent.
function snapshotPath(root, row) {
  const parts = row.storagePath.split('/');
  if (parts.length < 6 || parts.some(p => !p || p === '..' || p === '.' || p.includes('\\'))
    || parts[0] !== 'runs' || parts[1] !== row.runId || parts[2] !== 'traces' || parts[3] !== row.traceId || !['workspace','output'].includes(parts[4])) return null;
  let path = root;
  for (const part of parts) {
    if (!info(path)?.isDirectory()) return null;
    path = join(path,part);
  }
  const stat = info(path);
  return stat?.isFile() && stat.nlink === 1 ? path : null;
}

// Protect even a shared path if any visible artifact still reads its bytes.
function hiddenSnapshots(paths, db, operation) {
  installVisibleArtifactView(db);
  // APFS can resolve case or normalization variants to the same snapshot.
  const fileKey = value => value?.normalize('NFD').toLowerCase();
  const visible = new Set();
  for (const row of db.prepare("SELECT json_extract(value_json,'$.storagePath') path FROM visible_artifacts").iterate()) visible.add(fileKey(row.path));
  const files = new Map(), ids = [];
  for (const {value_json} of db.prepare("SELECT value_json FROM workspace_entities WHERE collection='artifacts' AND id NOT IN (SELECT id FROM visible_artifacts)").iterate()) {
    const row = JSON.parse(value_json);
    if (!row.storagePath || visible.has(fileKey(row.storagePath))) continue;
    const path = snapshotPath(paths.runFilesRoot,row);
    if (!path) continue;
    if (!row.contentPurgedAt) ids.push(row.id);
    if (operation !== 'hidden-artifacts' || row.contentPurgedAt) files.set(path,fileBytes(path));
  }
  const bytes = [...files.values()].reduce((a,b) => a+b,0);
  if (operation === 'hidden-artifacts') for (const path of files.keys()) unlinkSync(path);
  return {bytes,reclaimableBytes:bytes, count:files.size, ids};
}

// Preserve each live diagnostic writer's latest part, including idle sibling processes.
function logs(log, days, clean) {
  const latest = new Map(), entries = [];
  for (const name of names(log.directory)) {
    const match = logName.exec(name);
    if (!match) continue;
    const path = join(log.directory,name), stat = info(path);
    if (!stat?.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) continue;
    const [,prefix,pid,part] = match;
    entries.push({path,stat,prefix,pid:Number(pid),part:Number(part)});
    latest.set(prefix,Math.max(latest.get(prefix) ?? -1,Number(part)));
  }
  const total = measure(log.directory);
  let reclaimableBytes = 0, count = 0;
  for (const {path,stat,prefix,pid,part} of entries) {
    if (stat.mtimeMs >= Date.now() - days * 86400000 || path === log.filePath) continue;
    if (part === latest.get(prefix) && pid > 0 && pid <= 2147483647) {
      try { process.kill(pid,0); continue; } catch (error) { if (error.code !== 'ESRCH') continue; }
    }
    if (clean) unlinkSync(path);
    reclaimableBytes += stat.size; ++count;
  }
  return {...total,reclaimableBytes,count};
}

// Report legacy and unrecognized directories without walking private service identities.
function configurationDirectoryItems(paths, log) {
  const known = new Set(Object.values(configDirs));
  const prefixes = Object.values(configDirPrefixes);
  const legacy = new Map([[legacyConfigDirs.desktop,'legacy-config'],[legacyConfigDirs.runFiles,'legacy-run-files']]);
  for (const path of [paths.workspaceRoot,paths.runFilesRoot,paths.runtimeConfigRoot,paths.credentialsRoot,dirname(paths.databasePath),dirname(paths.authDatabasePath),log.directory]) {
    known.add(relative(paths.controlRoot,path).split(sep)[0]);
  }
  return names(paths.controlRoot).sort().flatMap(name => {
    if (known.has(name) || prefixes.some(prefix => name.startsWith(prefix) && name.length > prefix.length)) return [];
    const path = resolve(paths.controlRoot,name);
    return info(path)?.isDirectory() ? [{id:legacy.get(name) || 'unknown',name,path,bytes:measure(path).bytes}] : [];
  });
}

// Collect public rows or apply just the requested explicit operation.
function work({paths,log,operation,olderThanDays}) {
  const computedAt = new Date().toISOString();
  const receipt = (freedBytes,details) => ({target:operation,freedBytes,details});
  if (operation === 'logs') {
    const result = logs(log,olderThanDays,true);
    return receipt(result.reclaimableBytes,{count:result.count,olderThanDays});
  }
  const databases = ['database','history'].map((id,i) => ({id,path:paths.databasePath + (i ? '.history.sqlite' : '')}));
  const db = storageDatabaseExists(paths.databasePath) ? new DatabaseSync(paths.databasePath,{readOnly:true}) : null;
  try {
    if (!db && operation !== 'usage') throw Error('业务数据未就绪');
    if (operation === 'extensions') {
      const result = extensions(paths,db,true);
      return receipt(result.freedBytes,{count:result.count});
    }
    if (operation === 'hidden-artifacts' || operation === 'hidden-ids') {
      const result = hiddenSnapshots(paths,db,operation);
      return operation === 'hidden-ids' ? result.ids : receipt(result.bytes,{count:result.count});
    }
    const hidden = db ? hiddenSnapshots(paths,db,operation) : {bytes:0};
    const ext = extensions(paths,db,false);
    const recordParts = names(paths.runFilesRoot).map(id => ({id,...measure(join(paths.runFilesRoot,id))}));
    const records = recordParts.reduce((total,item) => ({bytes:total.bytes+item.bytes,fileCount:total.fileCount+item.fileCount}),{bytes:0,fileCount:0});
    const rows = [
      ...databases.map(({id,path}) => ({id,...databaseItem(path)})),
      {id:'records',...records,reclaimableBytes:hidden.bytes},
      ...['runs','communications'].map(id => ({id,bytes:0,fileCount:0,...recordParts.find(row => row.id === id),reclaimableBytes:id === 'runs' ? hidden.bytes : 0})),
      {id:'hidden-artifacts',bytes:hidden.bytes,reclaimableBytes:hidden.bytes},
      {id:'extensions',bytes:ext.bytes,reclaimableBytes:ext.reclaimableBytes},
      {id:'logs',...logs(log,7,false)}, {id:'browser',...directoryUsage(paths.controlRoot,configDirs.browser)},
      {id:'desktop-diagnostics',bytes:directoryUsage(paths.controlRoot,configDirs.crashDumps).bytes + directoryUsage(paths.controlRoot,configDirs.electronLogs).bytes},
      ...configurationDirectoryItems(paths,log)
    ];
    return {computedAt,items:rows.map(item => ({reclaimableBytes:0,...item,computedAt}))};
  } finally { db?.close(); }
}

if (!isMainThread && workerData?.operation) parentPort.postMessage(work(workerData));
