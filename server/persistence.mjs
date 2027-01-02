import { mkdirSync, lstatSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { usageReport } from "./usage.mjs";
import { TOOL_CACHE_DIRECTORIES } from "./tool-cache-directories.mjs";

import {createConfigurationStore,configurationValues,CONFIGURATION_COLLECTIONS} from './configuration-store.mjs';

const SNAPSHOT_ID = 1;
// Configuration directories listed newest-created first (reverse write position).
const NEWEST_CREATED_FIRST = new Set(['agents', 'roles', 'teams', 'workflowTemplates']);
const directoryField = name => `json_extract(value_json,'$.${name}')`;
const taskDirectoryClauses = archived => [
  `COALESCE(${directoryField('kind')},'ordinary') != 'automation'`,
  `${directoryField('archivedAt')} IS ${archived ? 'NOT ' : ''}NULL`
];

// The same partial-index predicates are used for counting and seeking. Keep
// marker fields in the Runtime index so even rejected audit rows stay cold.
const eventType = directoryField('type');
const timelineSources = [
  { key:'run_started', collection:'runs', time:'startedAt' },
  { key:'trace_started', collection:'traces', time:'startedAt' },
  { key:'message', collection:'messages', time:'createdAt', condition:`${directoryField('sender.type')} IN ('human','agent')` },
  { key:'artifact', collection:'artifacts', time:'createdAt' },
  { key:'trace_ended', collection:'traces', time:'endedAt' },
  { key:'event', family:'milestone', collection:'events', time:'timestamp', condition:`substr(${eventType},1,4)='run.'`, extra:[eventType] },
  { key:'event', family:'runtime', collection:'events', time:'timestamp', condition:`${eventType}='runtime.event'`, extra:[
    directoryField('data.batonTrace.version'), directoryField('data.batonTrace.kind'), "json_type(value_json,'$.data.batonTrace')",
    directoryField('data.auditVersion'), directoryField('data.presentation'),
  ] },
].map(({key,family=key,collection,time,condition,extra=[]},rank) => {
  const table = collection === 'events' ? 'workspace_event_rows' : 'workspace_entities';
  const timeField = directoryField(time);
  const predicate = [`collection='${collection}'`, `${timeField} IS NOT NULL`, condition].filter(Boolean).join(' AND ');
  const run = collection === 'runs' ? 'id' : directoryField('runId');
  const index = `workspace_timeline_${family}`;
  const columns = [run,timeField,'position','id',...extra].join(',');
  return {key,family,collection,rank,table,timeField,predicate,run,index,
    indexSql:collection === 'runs' ? '' : `CREATE INDEX IF NOT EXISTS ${index} ON ${table}(${columns}) WHERE ${predicate};`};
});

// Cold rows retain identities/order only; bodies are loaded when a command reads them.
// A bounded clean-row cache is safe because dirty rows stay pinned until commit.
export const ROW_SOURCE = Symbol.for('baton.rows');
function lazyRows(loadMetadata, read, readField, cacheLimit = 256) {
  let metadata;
  const target = [], cache = new Map(), live = new Map(), pinned = new Set();
  const ensureMetadata = () => {
    if (!metadata) { metadata = loadMetadata(); target.length = metadata.length; }
    return metadata;
  };
  const row = index => {
    if (Object.hasOwn(target,index)) return target[index];
    const meta = ensureMetadata()[index]; if (!meta) return undefined;
    if (!cache.has(meta.id)) { const value=live.get(meta.id)?.deref() || JSON.parse(read(meta.id).value_json);cache.set(meta.id,value);live.set(meta.id,new WeakRef(value)); }
    return cache.get(meta.id);
  };
  const source = {
    idAt: index => Object.hasOwn(target,index) ? target[index]?.id : ensureMetadata()[index]?.id,
    field: name => readField(name),
    pin: id => pinned.add(id),
    release() {
      if (!metadata) return;
      // Appended/edited rows become cold-readable after their durable commit.
      // A live proxy keeps identity through WeakRef, without pinning all history.
      for(const key of Object.keys(target)) if(/^\d+$/.test(key)) {
        const value=target[key];if(!value?.id)continue;
        metadata[Number(key)]={id:value.id,position:Number(key)};live.set(value.id,new WeakRef(value));cache.set(value.id,value);delete target[key];
      }
      metadata.length=target.length;pinned.clear();
      if(cache.size>cacheLimit)for(const id of cache.keys()){cache.delete(id);if(cache.size<=cacheLimit)break;}
    },
    size: () => cache.size
  };
  return new Proxy(target, {
    get(array,key,receiver) {if(key===ROW_SOURCE)return source;if(/^\d+$/.test(String(key)))return row(Number(key));if(key==='length')ensureMetadata();return Reflect.get(array,key,receiver);},
    has(array,key) {if(/^\d+$/.test(String(key)))ensureMetadata();return /^\d+$/.test(String(key)) && Number(key)<array.length || Reflect.has(array,key);},
    set(array,key,value) {if(key==='length'||/^\d+$/.test(String(key)))ensureMetadata();return Reflect.set(array,key,value);}
  });
}

// SQLite may open sidecars beside the main file. Never follow a substituted link.
export function storageDatabaseExists(path) {
  const directory = lstatSync(dirname(path),{throwIfNoEntry:false});
  if (directory && !directory.isDirectory()) throw Error('SQLite 目录必须为真实目录');
  for (const file of [path,path+'-wal',path+'-shm']) {
    const stat = lstatSync(file,{throwIfNoEntry:false});
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('SQLite 路径必须是常规文件');
  }
  return Boolean(lstatSync(path,{throwIfNoEntry:false}));
}

// Measure the main file plus WAL around an explicit out-of-transaction compaction.
export function compactStorageDatabase(path, connection) {
  const bytes = () => [path,path+'-wal'].reduce((sum,file) => sum+(lstatSync(file,{throwIfNoEntry:false})?.size || 0),0);
  if (path !== ':memory:' && !storageDatabaseExists(path)) {
    if (connection) throw Error('业务数据库文件已移除，请检查存储目录');
    return {beforeBytes:0,bytes:0,freedBytes:0};
  }
  const before = bytes(), db = connection || new DatabaseSync(path);
  try {
    if (db.isTransaction) throw Error('数据库事务尚未结束，请稍后清理');
    db.exec('PRAGMA auto_vacuum=INCREMENTAL; VACUUM');
    if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw Error('数据库正在使用，请稍后重试回收');
    const after = bytes();
    return {beforeBytes:before,bytes:after,freedBytes:Math.max(0,before-after)};
  } finally { if (!connection) db.close(); }
}

// Share the exact visibility predicate with the read-only storage worker.
export function installVisibleArtifactView(database) {
  // Maintenance may inspect an older database before its indexes are migrated.
  // A general run index here scans every artifact once per candidate.
  const markerIndex = database.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='workspace_venv_markers'").get()
    ? 'INDEXED BY workspace_venv_markers' : '';
  database.exec(`
    CREATE TEMP VIEW visible_artifacts AS SELECT a.* FROM workspace_entities a
      WHERE a.collection='artifacts'
        AND '/' || json_extract(a.value_json,'$.name') NOT GLOB '*/venv/*'
        AND '/' || json_extract(a.value_json,'$.name') NOT GLOB '*/.venv/*'
        ${TOOL_CACHE_DIRECTORIES.map(name => `AND '/' || json_extract(a.value_json,'$.name') NOT GLOB '*/${name}/*'`).join('\n        ')}
        AND NOT EXISTS (SELECT 1 FROM workspace_entities marker ${markerIndex}
          WHERE marker.collection='artifacts' AND json_extract(marker.value_json,'$.name') GLOB '*/pyvenv.cfg'
            AND json_extract(marker.value_json,'$.runId')=json_extract(a.value_json,'$.runId')
            AND instr(json_extract(a.value_json,'$.name'),substr(json_extract(marker.value_json,'$.name'),1,length(json_extract(marker.value_json,'$.name'))-10))=1);`);
}

export function createSqlitePersistence(databasePath = ":memory:", { onSaveDiagnostic, onLoadDiagnostic, configurationDirectory, configurationPublish } = {}) {
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA auto_vacuum = INCREMENTAL;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS workspace_snapshots (
      id INTEGER PRIMARY KEY CHECK (id = ${SNAPSHOT_ID}),
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS configuration_revision (id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS workspace_revision (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL) STRICT;
    INSERT OR IGNORE INTO workspace_revision VALUES(1,0);
    CREATE TABLE IF NOT EXISTS workspace_changes(collection TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(collection,id)) STRICT;
    CREATE INDEX IF NOT EXISTS workspace_changes_revision ON workspace_changes(revision);
    CREATE TABLE IF NOT EXISTS workspace_entities (
      collection TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, value_json TEXT NOT NULL,
      PRIMARY KEY(collection,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS workspace_entity_order ON workspace_entities(collection,position);
    CREATE INDEX IF NOT EXISTS workspace_entity_run ON workspace_entities(collection,json_extract(value_json,'$.runId'),position);
    CREATE INDEX IF NOT EXISTS workspace_entity_run_agent ON workspace_entities(collection,json_extract(value_json,'$.runId'),json_extract(value_json,'$.agentId'),position);
    CREATE INDEX IF NOT EXISTS workspace_entity_status ON workspace_entities(collection,json_extract(value_json,'$.status'),position);
    CREATE INDEX IF NOT EXISTS workspace_entity_conversation ON workspace_entities(collection,json_extract(value_json,'$.conversationId'),position);
    CREATE INDEX IF NOT EXISTS workspace_entity_conversation_agent ON workspace_entities(collection,json_extract(value_json,'$.conversationId'),json_extract(value_json,'$.agentId'),position);
    CREATE INDEX IF NOT EXISTS workspace_message_role ON workspace_entities(collection,json_extract(value_json,'$.runId'),json_extract(value_json,'$.sender.type'),position);
    CREATE INDEX IF NOT EXISTS workspace_message_reply ON workspace_entities(json_extract(value_json,'$.runId'),json_extract(value_json,'$.replyToMessageId'),position,id) WHERE collection='messages' AND json_extract(value_json,'$.replyToMessageId') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS workspace_message_sender ON workspace_entities(collection,json_extract(value_json,'$.conversationId'),json_extract(value_json,'$.sender.type'),position);
    CREATE INDEX IF NOT EXISTS workspace_entity_automation ON workspace_entities(collection,json_extract(value_json,'$.automationId'),json_extract(value_json,'$.plannedAt') DESC,id DESC);
    CREATE INDEX IF NOT EXISTS workspace_automation_due ON workspace_entities(collection,json_extract(value_json,'$.enabled'),json_extract(value_json,'$.nextTriggerAt'));
    CREATE TABLE IF NOT EXISTS workspace_entity_collections(name TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS workspace_event_collections (name TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS workspace_event_rows (
      collection TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, value_json TEXT NOT NULL,
      PRIMARY KEY(collection, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS workspace_event_member ON workspace_event_rows(collection,json_extract(value_json,'$.runId'),json_extract(value_json,'$.actor.id'),position);
    CREATE INDEX IF NOT EXISTS workspace_event_conversation ON workspace_event_rows(collection,json_extract(value_json,'$.conversationId'),json_extract(value_json,'$.agentId'),position);
    CREATE INDEX IF NOT EXISTS workspace_event_conversation_order ON workspace_event_rows(collection,json_extract(value_json,'$.conversationId'),position);
    CREATE INDEX IF NOT EXISTS workspace_event_delivery ON workspace_event_rows(collection,json_extract(value_json,'$.deliveryId'),json_extract(value_json,'$.attempt'),json_extract(value_json,'$.type'),position);
    CREATE INDEX IF NOT EXISTS workspace_event_kind ON workspace_event_rows(collection,json_extract(value_json,'$.runId'),json_extract(value_json,'$.type'),json_extract(value_json,'$.data.acceptanceRequest.traceId'),position);
    CREATE INDEX IF NOT EXISTS workspace_event_error_time ON workspace_event_rows((CASE WHEN json_extract(value_json,'$.type')='failed' OR json_extract(value_json,'$.type') LIKE '%.failed' OR json_extract(value_json,'$.data.presentation')='error' OR json_extract(value_json,'$.data.status')='failed' THEN 1 ELSE 0 END),COALESCE(json_extract(value_json,'$.timestamp'),json_extract(value_json,'$.createdAt')) DESC,id DESC);
    CREATE INDEX IF NOT EXISTS workspace_event_global_time ON workspace_event_rows(COALESCE(json_extract(value_json,'$.timestamp'),json_extract(value_json,'$.createdAt')) DESC,id DESC);
    CREATE INDEX IF NOT EXISTS workspace_event_time ON workspace_event_rows(collection,COALESCE(json_extract(value_json,'$.timestamp'),json_extract(value_json,'$.createdAt')) DESC,id DESC);
    ${timelineSources.map(source => source.indexSql).join('\n')}
    CREATE INDEX IF NOT EXISTS workspace_venv_markers ON workspace_entities(json_extract(value_json,'$.runId'),json_extract(value_json,'$.name'))
      WHERE collection='artifacts' AND json_extract(value_json,'$.name') GLOB '*/pyvenv.cfg';
  `);
  // Invalidate within the same SQLite transaction as the underlying invocation.
  // Status, transcript and progress-only writes leave the saved report intact.
  database.exec(`
    CREATE TABLE IF NOT EXISTS task_usage_stats(task_id TEXT PRIMARY KEY, report_json TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS task_usage_pending ON task_usage_stats(task_id) WHERE report_json IS NULL;
    CREATE TRIGGER IF NOT EXISTS task_usage_create AFTER INSERT ON workspace_entities WHEN NEW.collection='tasks'
    BEGIN INSERT OR IGNORE INTO task_usage_stats(task_id) VALUES(NEW.id); END;
    CREATE TRIGGER IF NOT EXISTS task_usage_delete AFTER DELETE ON workspace_entities WHEN OLD.collection='tasks'
    BEGIN DELETE FROM task_usage_stats WHERE task_id=OLD.id; END;
  `);
  for (const [collection, fields] of [
    ['traces',['runId','agentId','runtime.provider','runtime.model','sessionMode','usage']],
    ['runs',['taskId','manager.id','manager.sourceAgentId']],
    ['agents',['name']],
  ]) {
    for (const [operation, references] of [['INSERT',['NEW']],['DELETE',['OLD']],['UPDATE',['OLD','NEW']]]) {
      const field = (row, key) => `json_extract(${row}.value_json,'$.${key}')`;
      const ids = references.map(row => field(row, collection === 'runs' ? 'taskId' : 'runId')).join(',');
      const scope = collection === 'runs' ? `WHERE task_id IN (${ids})` : collection === 'traces'
        ? `WHERE task_id IN (SELECT json_extract(value_json,'$.taskId') FROM workspace_entities WHERE collection='runs' AND id IN (${ids}))` : '';
      const changed = operation === 'UPDATE' ? ' AND (' + fields.map(key => field('OLD',key)+' IS NOT '+field('NEW',key)).join(' OR ') + ')' : '';
      database.exec(`CREATE TRIGGER IF NOT EXISTS task_usage_${collection}_${operation} AFTER ${operation} ON workspace_entities
        WHEN ${references[0]}.collection='${collection}'${changed}
        BEGIN UPDATE task_usage_stats SET report_json=NULL ${scope}; END;`);
    }
  }
  database.exec(`CREATE INDEX IF NOT EXISTS workspace_file_version ON workspace_entities(json_extract(value_json,'$.runId'),json_extract(value_json,'$.name'),json_extract(value_json,'$.version'))
    WHERE collection='artifacts';
    CREATE INDEX IF NOT EXISTS workspace_manager_reports ON workspace_entities(json_extract(value_json,'$.runId'),json_extract(value_json,'$.traceId'),position)
    WHERE collection='messages' AND json_extract(value_json,'$.kind')='manager_decision'`);
  installVisibleArtifactView(database);
  const loadSnapshot = database.prepare("SELECT state_json FROM workspace_snapshots WHERE id = ?");
  const snapshotExists = database.prepare("SELECT 1 FROM workspace_snapshots WHERE id=?");
  const pendingUsage = database.prepare("SELECT task_id FROM task_usage_stats WHERE report_json IS NULL");
  const markChange = database.prepare("INSERT INTO workspace_changes VALUES(?,?,?) ON CONFLICT(collection,id) DO UPDATE SET revision=excluded.revision");
  const saveSnapshot = database.prepare(`
    INSERT INTO workspace_snapshots (id, state_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at
  `);
  const readCollections = database.prepare("SELECT name FROM workspace_event_collections");
  const readEvents = database.prepare("SELECT id,position,value_json FROM workspace_event_rows WHERE collection=? ORDER BY position");
  const insertCollection = database.prepare("INSERT OR IGNORE INTO workspace_event_collections VALUES (?)");
  const removeCollection = database.prepare("DELETE FROM workspace_event_collections WHERE name=?");
  const removeEvents = database.prepare("DELETE FROM workspace_event_rows WHERE collection=?");
  const removeEvent = database.prepare("DELETE FROM workspace_event_rows WHERE collection=? AND id=?");
  const writeEvent = database.prepare("INSERT INTO workspace_event_rows VALUES (?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET position=excluded.position,value_json=excluded.value_json");
  const entityCollections = database.prepare('SELECT name FROM workspace_entity_collections');
  const entityRows = database.prepare('SELECT id,position,value_json FROM workspace_entities WHERE collection=? ORDER BY position');
  const entityWrite = database.prepare('INSERT INTO workspace_entities VALUES(?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET position=excluded.position,value_json=excluded.value_json');
  const entityDelete = database.prepare('DELETE FROM workspace_entities WHERE collection=? AND id=?');
  const entityCollectionWrite = database.prepare('INSERT OR IGNORE INTO workspace_entity_collections VALUES(?)');
  let entities = new Map();
  if(database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='extension_catalog'").get()){database.close();throw new Error('旧 SQLite 扩展清单已废弃；请停机显式整理为配置 JSON，不会自动迁移或清除业务数据');}
  let configuration;
  try{configuration=createConfigurationStore({directory:configurationDirectory??(databasePath===':memory:'?null:dirname(databasePath)),databasePath,committedRevision:database.prepare('SELECT revision FROM configuration_revision WHERE id=1').get()?.revision,publish:configurationPublish});}catch(error){database.close();throw error;}

  // Read narrow accounting facts without loading prompts, tool output or employee configurations.
  let taskCalls;
  function* usageCalls({taskId,runId,agentId,automationId},{from,to}) {
    const traces = [], args = [];
    // The manager has a Run-specific participant ID; reporting follows the employee who held the role.
    const participant = "json_extract(t.value_json,'$.agentId')";
    const employee = `CASE WHEN ${participant}=json_extract(r.value_json,'$.manager.id')
      THEN coalesce(json_extract(r.value_json,'$.manager.sourceAgentId'),${participant}) ELSE ${participant} END`;
    const condition = (sql,value) => { if (value) { traces.push(sql); args.push(value); } };
    // Unary + removes the TEXT affinity of the subquery result without converting
    // IDs. SQLite can then probe the JSON runId expression index for each Run.
    condition(`json_extract(t.value_json,'$.runId') IN
      (SELECT +id FROM workspace_entities WHERE collection='runs' AND json_extract(value_json,'$.taskId')=?)`,taskId);
    condition('r.id=?',runId);
    condition("json_extract(k.value_json,'$.automationId')=?",automationId);
    condition(employee+'=?',agentId);
    condition("json_extract(t.value_json,'$.startedAt')>=?",from);
    condition("json_extract(t.value_json,'$.startedAt')<?",to);
    const taskOnly = taskId && traces.length===1;
    const statement = (taskOnly && taskCalls) || database.prepare(`SELECT json_extract(t.value_json,'$.usage') usage, json_extract(t.value_json,'$.runtime.provider') provider,
      json_extract(t.value_json,'$.sessionMode') sessionMode,nullif(json_extract(t.value_json,'$.runtime.model'),'') model,${employee} agentId,
      json_extract(a.value_json,'$.name') agentName,k.id taskId,json_extract(k.value_json,'$.title') title,json_extract(k.value_json,'$.automationTriggerId') roundId
      FROM workspace_entities t JOIN workspace_entities r ON r.collection='runs' AND r.id=json_extract(t.value_json,'$.runId')
      JOIN workspace_entities k ON k.collection='tasks' AND k.id=json_extract(r.value_json,'$.taskId')
      LEFT JOIN workspace_entities a ON a.collection='agents' AND a.id=${employee}
      WHERE t.collection='traces' ${traces.map(sql => 'AND '+sql).join(' ')}`);
    if (taskOnly) taskCalls = statement;
    yield* statement.iterate(...args);
    if (taskId || runId || automationId) return;
    // The immutable started event supplies the original timestamp even for old attempts.
    const filters = [], values = [];
    for (const [expr,value] of [["json_extract(e.value_json,'$.agentId')=?",agentId],["json_extract(e.value_json,'$.createdAt')>=?",from],
      ["json_extract(e.value_json,'$.createdAt')<?",to]]) {
      if (value) { filters.push(expr); values.push(value); }
    }
    yield* database.prepare(`SELECT json_extract(i.value,'$.usage') usage,json_extract(i.value,'$.provider') provider,
      json_extract(i.value,'$.sessionMode') sessionMode,nullif(json_extract(d.value_json,'$.agentSnapshot.runtime.model'),'') model,json_extract(d.value_json,'$.agentId') agentId,
      json_extract(d.value_json,'$.agentSnapshot.name') agentName FROM workspace_event_rows e
      JOIN workspace_entities d ON d.collection='communicationDeliveries' AND d.id=json_extract(e.value_json,'$.deliveryId')
      LEFT JOIN json_each(d.value_json,'$.invocations') i ON json_extract(i.value,'$.attempt')=json_extract(e.value_json,'$.attempt')
      WHERE e.collection='communicationEvents' AND json_extract(e.value_json,'$.type')='started' ${filters.map(sql => 'AND '+sql).join(' ')}`).iterate(...values);
  }

  const readTaskUsage = database.prepare('SELECT report_json FROM task_usage_stats WHERE task_id=?');
  const writeTaskUsage = database.prepare(`INSERT INTO task_usage_stats(report_json,task_id) SELECT ?,id FROM workspace_entities WHERE collection='tasks' AND id=?
    ON CONFLICT(task_id) DO UPDATE SET report_json=excluded.report_json`);
  function refreshTaskUsage(taskId) {
    const report = usageReport({usageCalls}, {taskId}, {});
    writeTaskUsage.run(JSON.stringify(report), taskId);
    return report;
  }
  function taskUsageReport(taskId) {
    const cached = readTaskUsage.get(taskId)?.report_json;
    if (cached) return JSON.parse(cached);
    // A read following an external transactional change may encounter an invalidated row.
    database.exec('BEGIN IMMEDIATE');
    try {
      const report = refreshTaskUsage(taskId);
      database.exec('COMMIT');
      return report;
    } catch (error) { database.exec('ROLLBACK'); throw error; }
  }
  const missingTaskUsage = database.prepare(`SELECT id FROM workspace_entities AS task WHERE collection='tasks'
    AND NOT EXISTS (SELECT 1 FROM task_usage_stats WHERE task_id=task.id)`);
  if (missingTaskUsage.get()) {
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const {id} of missingTaskUsage.all()) refreshTaskUsage(id);
      database.exec('COMMIT');
    } catch (error) { database.exec('ROLLBACK'); database.close(); throw error; }
  }

  let cached = new Map();
  let metadataLoaders = new Map();
  const metadataFor = (table, name, cache) => {
    const started = performance.now();
    const rows = database.prepare(`SELECT id,position FROM ${table} WHERE collection=? ORDER BY position`).all(name);
    const read = id => database.prepare(`SELECT value_json FROM ${table} WHERE collection=? AND id=?`).get(name,id);
    for (const entry of rows) cache.set(entry.id, { position: entry.position, get json() { return read(entry.id).value_json; } });
    try { onLoadDiagnostic?.({ collection: name, rows: rows.length, elapsedMs: performance.now() - started }); } catch { /* Diagnostics do not change stored facts. */ }
    return rows;
  };

  return {
    // Use the live service connection, outside Store transactions.
    compactDatabase() { return compactStorageDatabase(databasePath,database); },
    clearExecutionCollections(names) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const snapshot = loadSnapshot.get(SNAPSHOT_ID);
        const state = snapshot && JSON.parse(snapshot.state_json);
        for (const name of names) {
          for (const table of ['workspace_entities', 'workspace_event_rows', 'workspace_changes']) {
            database.prepare(`DELETE FROM ${table} WHERE collection=?`).run(name);
          }
          if (state && Object.hasOwn(state, name)) state[name] = [];
        }
        // Preserve configuration audit events and their relative order.
        const historyRows = `SELECT id FROM workspace_event_rows WHERE collection='events' AND
          (json_extract(value_json,'$.runId') IS NOT NULL OR json_extract(value_json,'$.data.taskId') IS NOT NULL
          OR json_extract(value_json,'$.data.triggerId') IS NOT NULL OR json_extract(value_json,'$.type') LIKE 'task.%')`;
        for (const table of ['workspace_changes','workspace_event_rows']) {
          database.exec(`DELETE FROM ${table} WHERE collection='events' AND id IN (${historyRows})`);
        }
        database.exec(`WITH ordered AS MATERIALIZED (
          SELECT id, row_number() OVER (ORDER BY position) - 1 AS pos FROM workspace_event_rows WHERE collection='events'
        ) UPDATE workspace_event_rows AS event SET position=ordered.pos FROM ordered WHERE event.collection='events' AND event.id=ordered.id`);
        if (state) {
          if (Array.isArray(state.events)) state.events = state.events.filter(e => !e.runId && !e.data?.taskId && !e.data?.triggerId && !e.type?.startsWith('task.'));
          saveSnapshot.run(SNAPSHOT_ID,JSON.stringify(state),new Date().toISOString());
        }
        database.exec('UPDATE workspace_revision SET revision=revision+1 WHERE id=1; COMMIT');
      } catch (error) { database.exec('ROLLBACK'); throw error; }
      database.exec('PRAGMA incremental_vacuum');
    },
    configurationBlocked(){return configuration.blocked();},
    configurationValues(){return configuration.values();},
    load({lazy = false} = {}) {
      metadataLoaders = new Map();
      const row = loadSnapshot.get(SNAPSHOT_ID);
      if (!row) { cached = new Map(); return null; }
      const state = JSON.parse(row.state_json);
      entities = new Map();
      for (const {name} of entityCollections.all()) {
        const cache = new Map();
        if (lazy) {
          const read=id=>database.prepare('SELECT value_json FROM workspace_entities WHERE collection=? AND id=?').get(name,id);
          let metadata;
          const loadMetadata=()=>metadata ||= metadataFor('workspace_entities',name,cache);
          metadataLoaders.set(name,loadMetadata);
          state[name]=lazyRows(loadMetadata,read,field=>{
            if(!/^[a-zA-Z]+$/.test(field))throw new Error('Invalid entity field');
            return database.prepare(`SELECT id,json_extract(value_json,'$.${field}') value FROM workspace_entities WHERE collection=? ORDER BY position`).all(name);
          });
        } else state[name] = entityRows.all(name).map(item => {cache.set(item.id,{json:item.value_json,position:item.position});return JSON.parse(item.value_json);});
        entities.set(name,cache);
      }
      const values=configuration.values();
      if(values.settings)state.settings={...values.settings,...state.settings};
      for(const key of CONFIGURATION_COLLECTIONS)if(values[key])state[key]=values[key];
      const loaded = new Map();
      for (const { name } of readCollections.all()) {
        const entries = new Map();
        if (lazy) {
          const read=id=>database.prepare('SELECT value_json FROM workspace_event_rows WHERE collection=? AND id=?').get(name,id);
          let metadata;
          const loadMetadata=()=>metadata ||= metadataFor('workspace_event_rows',name,entries);
          metadataLoaders.set(name,loadMetadata);
          state[name]=lazyRows(loadMetadata,read,field=>{
            if(!/^[a-zA-Z]+$/.test(field))throw new Error('Invalid event field');
            return database.prepare(`SELECT id,json_extract(value_json,'$.${field}') value FROM workspace_event_rows WHERE collection=? ORDER BY position`).all(name);
          });
        } else state[name] = readEvents.all(name).map((item) => {
          const value = JSON.parse(item.value_json);
          entries.set(item.id, { json: item.value_json, position: item.position });
          return value;
        });
        loaded.set(name, entries);
      }
      cached = loaded;
      return state;
    },
    revision() { return database.prepare('SELECT revision FROM workspace_revision WHERE id=1').get().revision; },
    changesSince(revision) { return database.prepare('SELECT collection,id FROM workspace_changes WHERE revision>?').all(revision); },
    communicationUnread(thread) {
      const position=thread.humanReadThroughMessageId?database.prepare("SELECT position FROM workspace_entities WHERE collection='communicationMessages' AND id=? AND json_extract(value_json,'$.conversationId')=?").get(thread.humanReadThroughMessageId,thread.id)?.position:-1;
      return database.prepare("SELECT count(*) total FROM workspace_entities WHERE collection='communicationMessages' AND json_extract(value_json,'$.conversationId')=? AND json_extract(value_json,'$.sender.type')='agent' AND position>?").get(thread.id,position??-1).total;
    },
    // Page lightweight keys in SQLite first. Transcript text, provider payloads and
    // snapshots are never deserialized en masse to serve a small timeline page.
    runTimelinePage(runId, { before, at, limit, milestoneTypes, runtime, runtimeVersion, runtimeKinds, runtimePresentations, filterTypes }) {
      const sources = timelineSources.filter(({family}) => (!filterTypes || family === 'milestone') && (runtime || family !== 'runtime'));
      const params = {run:runId};
      const branches = sources.map(source => {
        const bindings = {run:runId};
        let where = `${source.predicate} AND ${source.run}=:run`;
        if (source.family === 'milestone') {
          bindings.milestones = JSON.stringify(filterTypes || milestoneTypes);
          where += ` AND ${eventType} IN (SELECT value FROM json_each(:milestones))`;
        }
        if (source.family === 'runtime') {
          Object.assign(bindings,{runtimeVersion,runtimeKinds:JSON.stringify(runtimeKinds),presentations:JSON.stringify(runtimePresentations)});
          where += ` AND ((${directoryField('data.batonTrace.version')}=:runtimeVersion AND ${directoryField('data.batonTrace.kind')} IN (SELECT value FROM json_each(:runtimeKinds)))
            OR (COALESCE(json_type(value_json,'$.data.batonTrace'),'null')='null' AND ${directoryField('data.auditVersion')}=2
               AND ${directoryField('data.presentation')} IN (SELECT value FROM json_each(:presentations))))`;
        }
        Object.assign(params,bindings);
        const from = source.family === 'artifact' ? 'visible_artifacts' : source.table + (source.collection === 'runs' ? '' : ' INDEXED BY ' + source.index);
        return {...source, where, from, bindings, table:source.family === 'artifact' ? 'visible_artifacts' : source.table};
      });
      const cursor = before || at;
      let anchor;
      if (cursor) {
        const [prefix,id] = cursor.split(':');
        for (const source of branches.filter(item => item.key === prefix)) {
          // Primary-key seek verifies the exact same Run and visibility predicate.
          anchor = database.prepare(`SELECT ${source.timeField} AS timestamp, ${source.rank} AS rank, position,id
            FROM ${source.table} WHERE collection='${source.collection}' AND id=:anchorId AND ${source.where}`).get({...source.bindings,anchorId:id});
          if (anchor) break;
        }
        if (!anchor) throw new Error('时序图游标不属于当前执行或筛选结果');
      }
      const pages = branches.map(({key,collection,rank,timeField,from,where}) => {
        let boundary = '';
        if (anchor && rank === anchor.rank) {
          boundary = ` AND ${timeField}<=:timestamp AND (${timeField},position,id) ${at ? '<=' : '<'} (:timestamp,:position,:id)`;
        } else if (anchor) {
          boundary = ` AND ${timeField} ${rank < anchor.rank ? '<=' : '<'} :timestamp`;
        }
        return `SELECT * FROM (SELECT '${key}:' || id AS key,'${collection}' AS collection,id,${timeField} AS timestamp,
          ${rank} AS rank,position FROM ${from} WHERE ${where}${boundary}
          ORDER BY timestamp DESC,position DESC,id DESC LIMIT :size)`;
      });
      // Each branch supplies at most one page, independent of Run length.
      if (anchor) Object.assign(params,{timestamp:anchor.timestamp,position:anchor.position,id:anchor.id});
      const rows = database.prepare(`SELECT key,collection,id,timestamp FROM (${pages.join(' UNION ALL ')})
        ORDER BY timestamp DESC,rank DESC,position DESC,id DESC LIMIT :size`).all({...params,size:limit+1});
      const selected = rows.slice(0,limit).reverse();
      return { selected, hasMore:rows.length > limit, nextBefore:selected[0]?.key || null };
    },
    // Read only the public fields consumed by the timeline, including when a
    // cold legacy audit record still contains a large private message or tool body.
    runTimelineEvents(runId, ids) {
      if (!ids.length) return new Map();
      const rows = database.prepare(`SELECT e.id, ${eventType} type,
        ${directoryField('actor.id')} actorId, ${directoryField('actor.name')} actorName,
        COALESCE(${directoryField('data.traceId')},${directoryField('data.acceptanceRequest.traceId')}) traceId,
        CASE WHEN ${eventType} IN ('run.paused','run.blocked') THEN ${directoryField('data.reason')} END reason,
        ${directoryField('data.batonTrace.version')} version, ${directoryField('data.batonTrace.kind')} kind,
        ${directoryField('data.auditVersion')} auditVersion, ${directoryField('data.presentation')} presentation,
        ${directoryField('data.subtype')} subtype, ${directoryField('data.status')} status,
        COALESCE(${directoryField('data.providerEventType')},${directoryField('providerEventType')}) providerEventType,
        (COALESCE(${directoryField('data.contentRef')},'') != '' OR COALESCE(${directoryField('content.fields.text')},'') != '') contentRef
        FROM json_each(?) ids CROSS JOIN workspace_event_rows e
        WHERE e.collection='events' AND e.id=ids.value AND ${directoryField('runId')}=?`).all(JSON.stringify(ids),runId);
      return new Map(rows.map(({id,type,actorId,actorName,traceId,reason,version,kind,...audit}) => [id,{
        id,type,actor:{id:actorId,name:actorName},data:{traceId,reason,...audit,batonTrace:version ? {version,kind} : null},
      }]));
    },
    collaborationPage(runId,{before=null,limit=30,human=false}={}) {
      const where=["collection='messages'","json_extract(value_json,'$.runId')=?","json_extract(value_json,'$.sender.type') IN ('agent','human')"],values=[runId];
      if(human)where.push("(json_extract(value_json,'$.sender.type')='human' OR json_extract(value_json,'$.recipient.type')='human' OR (json_extract(value_json,'$.kind')='manager_decision' AND EXISTS(SELECT 1 FROM workspace_event_rows a WHERE a.collection='events' AND json_extract(a.value_json,'$.runId')=json_extract(workspace_entities.value_json,'$.runId') AND json_extract(a.value_json,'$.type')='run.awaiting_acceptance' AND json_extract(a.value_json,'$.data.acceptanceRequest.traceId')=json_extract(workspace_entities.value_json,'$.traceId'))))");
      const base=where.join(' AND '),total=database.prepare(`SELECT count(*) total FROM workspace_entities INDEXED BY workspace_message_role WHERE ${base}`).get(...values).total;
      if(before){const row=database.prepare(`SELECT position FROM workspace_entities WHERE ${base} AND id=?`).get(...values,before);if(!row)throw new Error('协作游标无效');where.push('position<?');values.push(row.position);}
      const rows=database.prepare(`SELECT id FROM workspace_entities INDEXED BY workspace_entity_run WHERE ${where.join(' AND ')} ORDER BY position DESC LIMIT ?`).all(...values,limit+1);
      const selected=rows.slice(0,limit).reverse().map(row=>row.id);return {selected,total,hasMore:rows.length>limit,nextBefore:selected[0]||null};
    },
    usageCalls,
    taskUsageReport,
    // Read only recent automatic retry facts, including attempts without a source message.
    providerRetryHistory(runId) {
      const rows = database.prepare(`SELECT json_extract(value_json,'$.message') AS message, json_extract(value_json,'$.data.dispatchId') AS dispatchId,
        json_extract(value_json,'$.data.autoRetry') AS retry
        FROM workspace_event_rows WHERE collection='events' AND json_extract(value_json,'$.runId')=?
        AND json_extract(value_json,'$.type')='dispatch.retry_scheduled' AND json_type(value_json,'$.data.autoRetry')='object'
        ORDER BY position DESC LIMIT 20`).all(runId);
      return rows.map(({ message, dispatchId, retry }) => ({ message, dispatchId, data:{ autoRetry:JSON.parse(retry) } }));
    },
    collaborationAnswers(runId, ids) {
      const rows = database.prepare(`SELECT workspace_entities.id FROM json_each(?) question JOIN workspace_entities ON collection='messages'
        AND ${directoryField('runId')}=? AND ${directoryField('replyToMessageId')}=question.value
        ORDER BY position,workspace_entities.id`).all(JSON.stringify(ids),runId);
      return rows.map(row => row.id).filter(Boolean);
    },
    collaborationContext(runId,messageIds,traceIds) {
      if(!messageIds.length)return {dispatchIds:[],eventIds:[]};const placeholders=messageIds.map(()=>'?').join(',');
      const dispatchIds=database.prepare(`SELECT id FROM workspace_entities WHERE collection='dispatches' AND json_extract(value_json,'$.runId')=? AND (json_extract(value_json,'$.sourceMessageId') IN (${placeholders}) OR json_extract(value_json,'$.waitingMessageId') IN (${placeholders}) OR EXISTS(SELECT 1 FROM json_each(value_json,'$.messageIds') WHERE value IN (${placeholders})))`).all(runId,...messageIds,...messageIds,...messageIds).map(row=>row.id);
      const eventIds=database.prepare(`SELECT id FROM workspace_event_rows WHERE collection='events' AND json_extract(value_json,'$.runId')=? AND json_extract(value_json,'$.type') IN ('run.awaiting_acceptance','dispatch.reports_coalesced','dispatch.retry_scheduled','dispatch.retry_stopped','dispatch.escalated','session.reset','session.runtime_changed','run.retry_requested','run.orchestration_retry_requested') AND ((json_extract(value_json,'$.data.acceptanceRequest.traceId') IN (SELECT value FROM json_each(?))) OR json_extract(value_json,'$.data.traceId') IN (SELECT value FROM json_each(?)) OR json_extract(value_json,'$.data.dispatchId') IN (SELECT value FROM json_each(?))) ORDER BY position`).all(runId,JSON.stringify(traceIds),JSON.stringify(traceIds),JSON.stringify(dispatchIds)).map(row=>row.id);
      return {dispatchIds,eventIds};
    },
    acceptanceReport(run) {
      const traceId = run.acceptanceRequest?.traceId;
      const managerId = run.acceptanceRequest?.managerAgentId ?? run.manager?.id;
      if (!traceId || !managerId) return null;
      const row = database.prepare(`SELECT json_extract(value_json,'$.content') AS report FROM workspace_entities
        WHERE collection='messages' AND json_extract(value_json,'$.runId')=? AND json_extract(value_json,'$.traceId')=?
          AND json_extract(value_json,'$.kind')='manager_decision' AND json_extract(value_json,'$.sender.type')='agent'
          AND json_extract(value_json,'$.sender.id')=? ORDER BY position DESC LIMIT 1`).get(run.id,traceId,managerId);
      return row?.report || null;
    },
    historyTracePage(trace,{after=0,high,limit=30}={}) {
      const where="collection='events' AND json_extract(value_json,'$.runId')=? AND json_extract(value_json,'$.actor.id')=? AND json_extract(value_json,'$.data.traceId')=?",values=[trace.runId,trace.agentId,trace.id];
      high??=database.prepare(`SELECT MAX(position)+1 high FROM workspace_event_rows WHERE ${where}`).get(...values).high||0;
      const rows=database.prepare(`SELECT position+1 id,value_json FROM workspace_event_rows WHERE ${where} AND position+1>? AND position+1<=? ORDER BY position LIMIT ?`).all(...values,after,high,limit+1).map(row=>({id:row.id,event:JSON.parse(row.value_json)}));
      return {rows,high};
    },
    traceCounts(runId) { return Object.fromEntries(database.prepare("SELECT json_extract(value_json,'$.agentId') agent,count(*) total FROM workspace_entities WHERE collection='traces' AND json_extract(value_json,'$.runId')=? GROUP BY json_extract(value_json,'$.agentId')").all(runId).map(row=>[row.agent,row.total])); },
    taskWorkflowReferences() { return database.prepare("SELECT DISTINCT json_extract(value_json,'$.workflowTemplateId') id,json_extract(value_json,'$.workflowSnapshot.name') name FROM workspace_entities WHERE collection='tasks' AND COALESCE(json_extract(value_json,'$.kind'),'ordinary')!='automation' AND json_extract(value_json,'$.workflowTemplateId') IS NOT NULL").all(); },
    overviewCounts() {
      const tasks=database.prepare("SELECT json_extract(value_json,'$.status') status,count(*) total FROM workspace_entities WHERE collection='tasks' AND COALESCE(json_extract(value_json,'$.kind'),'ordinary')!='automation' GROUP BY status").all();
      const runs=database.prepare("SELECT json_extract(r.value_json,'$.status') status,count(*) total FROM workspace_entities r JOIN workspace_entities t ON t.collection='tasks' AND t.id=json_extract(r.value_json,'$.taskId') WHERE r.collection='runs' AND COALESCE(json_extract(t.value_json,'$.kind'),'ordinary')!='automation' GROUP BY status").all();
      return {tasks:Object.fromEntries(tasks.map(row=>[row.status,row.total])),runs:Object.fromEntries(runs.map(row=>[row.status,row.total]))};
    },
    dueAutomations(at) { return database.prepare("SELECT id,json_extract(value_json,'$.nextTriggerAt') plannedAt FROM workspace_entities WHERE collection='automations' AND json_extract(value_json,'$.enabled')=1 AND json_extract(value_json,'$.nextTriggerAt')<=? ORDER BY json_extract(value_json,'$.nextTriggerAt'),id").all(at.toISOString()); },
    automationPage(automationId,{page=1,pageSize=20,search='',status='all'}={}) {
      page=Number(page);pageSize=Number(pageSize);if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw new Error('分页参数无效');
      const where=['e.collection=?'],values=[automationId?'automationTriggers':'automations'];
      if(automationId){where.push("json_extract(e.value_json,'$.automationId')=?");values.push(automationId);if(status&&status!=='all'){where.push("COALESCE(json_extract(r.value_json,'$.status'),json_extract(e.value_json,'$.outcome'))=?");values.push(status);}}
      else {if(search.trim()){where.push("instr(lower(json_extract(e.value_json,'$.title')||' '||json_extract(e.value_json,'$.objective')||' '||json_extract(e.value_json,'$.cron')),?)>0");values.push(search.trim().toLowerCase());}if(status&&status!=='all'){where.push("json_extract(e.value_json,'$.enabled')=?");values.push(status==='enabled'?1:0);}}
      const from="workspace_entities e LEFT JOIN workspace_entities r ON r.collection='runs' AND r.id=json_extract(e.value_json,'$.runId')",filter=where.join(' AND ');
      const total=database.prepare(`SELECT count(*) total FROM ${from} WHERE ${filter}`).get(...values).total,totalPages=Math.max(1,Math.ceil(total/pageSize));page=Math.min(page,totalPages);
      const items=database.prepare(`SELECT e.id FROM ${from} WHERE ${filter} ORDER BY json_extract(e.value_json,'$.${automationId?'plannedAt':'updatedAt'}') DESC,e.id DESC LIMIT ? OFFSET ?`).all(...values,pageSize,(page-1)*pageSize).map(row=>row.id);
      return {items,page,pageSize,total,totalPages};
    },
    latestAutomationTrigger(id, executedOnly = false) { return database.prepare(`SELECT id FROM workspace_entities WHERE collection='automationTriggers' AND json_extract(value_json,'$.automationId')=? ${executedOnly ? "AND json_extract(value_json,'$.runId') IS NOT NULL" : ''} ORDER BY json_extract(value_json,'$.createdAt') DESC,id DESC LIMIT 1`).get(id)?.id; },
    executionLogPage({source='all',level='all',before=null,limit=100}={}) {
      if(!['all','task','private','group'].includes(source)||!['all','error'].includes(level))throw new Error('日志筛选无效');
      if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw new Error('分页大小必须为 1–200');
      const time="COALESCE(json_extract(e.value_json,'$.timestamp'),json_extract(e.value_json,'$.createdAt'))";
      const kind="CASE WHEN e.collection='events' THEN 'task' WHEN json_extract(c.value_json,'$.kind') IN ('team','group') THEN 'group' ELSE 'private' END";
      const where=["((e.collection='events' AND json_extract(e.value_json,'$.runId') IS NOT NULL) OR (e.collection='communicationEvents' AND c.id IS NOT NULL))"],values=[];
      if(source!=='all'){where.push(`${kind}=?`);values.push(source);}
      if(level==='error')where.push("(CASE WHEN json_extract(e.value_json,'$.type')='failed' OR json_extract(e.value_json,'$.type') LIKE '%.failed' OR json_extract(e.value_json,'$.data.presentation')='error' OR json_extract(e.value_json,'$.data.status')='failed' THEN 1 ELSE 0 END)=1");
      const from="workspace_event_rows e INDEXED BY "+(level==='error'?'workspace_event_error_time':'workspace_event_global_time')+" LEFT JOIN workspace_entities c ON c.collection='communicationConversations' AND c.id=json_extract(e.value_json,'$.conversationId')";
      if(before){const cursor=database.prepare(`SELECT ${time} timestamp,e.id FROM ${from} WHERE ${where.join(' AND ')} AND e.id=?`).get(...values,before);if(!cursor)throw new Error('日志游标不存在，请刷新最新记录');where.push(`(${time},e.id)<(?,?)`);values.push(cursor.timestamp,cursor.id);}
      const rows=database.prepare(`SELECT e.collection,e.value_json FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${time} DESC,e.id DESC LIMIT ?`).all(...values,limit+1);
      return {rows:rows.slice(0,limit).map(row=>({collection:row.collection,event:JSON.parse(row.value_json)})),hasMore:rows.length>limit};
    },
    consolePage(runId,agentId,{traceId=null,before=null,limit=200}={}) {
      const where=["collection='events'","json_extract(value_json,'$.runId')=?","json_extract(value_json,'$.actor.id')=?"],values=[runId,agentId];
      if(traceId){where.push("json_extract(value_json,'$.data.traceId')=?");values.push(traceId);}
      const base=where.join(' AND '),total=database.prepare(`SELECT count(*) total FROM workspace_event_rows WHERE ${base}`).get(...values).total;
      if(before){const cursor=database.prepare(`SELECT position FROM workspace_event_rows WHERE ${base} AND id=?`).get(...values,before);if(!cursor)throw new Error('日志游标无效，请刷新日志');where.push('position<?');values.push(cursor.position);}
      const rows=database.prepare(`SELECT value_json FROM workspace_event_rows WHERE ${where.join(' AND ')} ORDER BY position DESC LIMIT ?`).all(...values,limit+1);
      const events=rows.slice(0,limit).reverse().map(row=>JSON.parse(row.value_json));
      return {events,total,hasMore:rows.length>limit,nextBefore:events[0]?.id||null};
    },
    // Handover review of one member's own console, from a pinned high-water
    // position in either direction: bodies, tools, errors and session or
    // execution boundaries. Prompt snapshots and routine bookkeeping stay out.
    consoleReviewPage({traceId=null,runId=null,conversationId=null,actorIds,boundary=null,high=null,descending=false,limit=20}) {
      if(!Array.isArray(actorIds)||!actorIds.length||!Number.isSafeInteger(limit)||limit<1||limit>200)throw new Error('控制台回顾参数无效');
      const type="json_extract(value_json,'$.type')",runtimeBody="(json_extract(value_json,'$.data.auditVersion')=2 AND (json_extract(value_json,'$.data.contentRef') IS NOT NULL OR json_extract(value_json,'$.data.presentation') IN ('tool','tool_result','error')))";
      const actors=actorIds.map(()=>'?').join(',');
      const where=runId!==null
        ? ["collection='events'","json_extract(value_json,'$.runId')=?",`json_extract(value_json,'$.actor.id') IN (${actors})`,`(${type} IN ('trace.accepted','trace.failed','trace.cancelled','session.created','session.resumed','session.reset','session.runtime_changed') OR (${type}='runtime.event' AND ${runtimeBody}))`]
        : ["collection='communicationEvents'","json_extract(value_json,'$.conversationId')=?",`json_extract(value_json,'$.agentId') IN (${actors})`,`(${type} IN ('started','completed','failed','cancelled','session_reset','session.created','session.resumed') OR (${type}!='prompt.snapshot' AND ${runtimeBody}))`];
      const values=[runId??conversationId,...actorIds];
      if (traceId) {
        where.push("json_extract(value_json,'$.data.traceId')=?");
        values.push(traceId);
      }
      const top=high??(database.prepare(`SELECT MAX(position) high FROM workspace_event_rows WHERE ${where.join(' AND ')}`).get(...values).high||0);
      where.push('position<=?');values.push(top);
      if(boundary!==null){where.push(descending?'position<?':'position>?');values.push(boundary);}
      const rows=database.prepare(`SELECT position,value_json FROM workspace_event_rows WHERE ${where.join(' AND ')} ORDER BY position ${descending?'DESC':'ASC'} LIMIT ?`).all(...values,limit+1);
      return {high:top,rows:rows.slice(0,limit).map(row=>({position:row.position,event:JSON.parse(row.value_json)})),hasMore:rows.length>limit};
    },
    communicationEventPage(conversationId,{agentId=null,deliveryId=null,before=null,limit=100,excludePrompts=false}={}) {
      if(!Number.isInteger(limit)||limit<1||limit>200)throw new Error('分页大小必须为 1–200');
      const where=["collection='communicationEvents'","json_extract(value_json,'$.conversationId')=?"],values=[conversationId];
      if(agentId){where.push("json_extract(value_json,'$.agentId')=?");values.push(agentId);}
      if(deliveryId){where.push("json_extract(value_json,'$.deliveryId')=?");values.push(deliveryId);}
      if(excludePrompts)where.push("json_extract(value_json,'$.type')!='prompt.snapshot'");
      if(before){const row=database.prepare(`SELECT position FROM workspace_event_rows WHERE ${where.join(' AND ')} AND id=?`).get(...values,before);if(!row)throw new Error('沟通游标不存在');where.push('position<?');values.push(row.position);}
      const rows=database.prepare(`SELECT value_json FROM workspace_event_rows WHERE ${where.join(' AND ')} ORDER BY position DESC LIMIT ?`).all(...values,limit+1);
      const items=rows.slice(0,limit).reverse().map(row=>JSON.parse(row.value_json));return {items,hasMore:rows.length>limit,nextBefore:items[0]?.id||null};
    },
    communicationCallEvents(conversationId,deliveryId,attempt) {
      return database.prepare("SELECT value_json FROM workspace_event_rows INDEXED BY workspace_event_delivery WHERE collection='communicationEvents' AND json_extract(value_json,'$.deliveryId')=? AND json_extract(value_json,'$.attempt')=? AND json_extract(value_json,'$.conversationId')=? AND json_extract(value_json,'$.type') IN ('started','prompt.snapshot','completed','failed') ORDER BY position").all(deliveryId,attempt,conversationId).map(row=>JSON.parse(row.value_json));
    },
    communicationConsoleMembers(conversationId) {
      return database.prepare("SELECT id,json_extract(value_json,'$.agentId') agentId,MAX(position) FROM workspace_entities INDEXED BY workspace_entity_conversation_agent WHERE collection='communicationDeliveries' AND json_extract(value_json,'$.conversationId')=? GROUP BY json_extract(value_json,'$.agentId')").all(conversationId);
    },
    visibleArtifactIds(runId) {
      return database.prepare(`SELECT id FROM visible_artifacts WHERE ${directoryField('runId')}=? ORDER BY position`).all(runId).map(row=>row.id);
    },
    artifactPage(runId, before, limit) {
      const run = directoryField('runId');
      const anchor = before && database.prepare(`SELECT position FROM visible_artifacts WHERE ${run}=? AND id=?`).get(runId,before);
      if (before && !anchor) throw new Error('产物游标无效');
      const ids = database.prepare(`SELECT id FROM visible_artifacts WHERE ${run}=? ${anchor ? 'AND position<?' : ''}
        ORDER BY position DESC LIMIT ?`).all(runId,...(anchor ? [anchor.position] : []),limit+1);
      return {ids:ids.slice(0,limit).map(row=>row.id),hasMore:ids.length>limit};
    },
    // Resolve a preceding snapshot using the same visibility as the version list.
    latestArtifactVersion(runId, name) {
      return database.prepare(`SELECT json_extract(value_json,'$.version') AS version FROM workspace_entities
        WHERE collection='artifacts' AND json_extract(value_json,'$.runId')=? AND json_extract(value_json,'$.name')=?
        ORDER BY json_extract(value_json,'$.version') DESC LIMIT 1`).get(runId,name)?.version || 0;
    },
    artifactVersionId(runId, name, version) {
      return database.prepare(`SELECT id FROM visible_artifacts WHERE json_extract(value_json,'$.runId')=? AND json_extract(value_json,'$.name')=?
        AND json_extract(value_json,'$.version')=? LIMIT 1`).get(runId,name,version)?.id;
    },
    findEntities(collection, filters, {limit=100,last=false}={}) {
      const where=['collection=?'], values=[collection];
      for(const [field,value] of Object.entries(filters)) {
        if(!['runId','agentId','taskId','conversationId','status'].includes(field))throw new Error('无效查询字段');
        where.push(`json_extract(value_json,'$.${field}')=?`);values.push(value);
      }
      return database.prepare(`SELECT id FROM workspace_entities WHERE ${where.join(' AND ')} ORDER BY position ${last?'DESC':'ASC'} LIMIT ?`).all(...values,limit).map(row=>row.id);
    },
    countTasksByStatus(statuses) {
      const placeholders = statuses.map(() => '?').join(',');
      return database.prepare(`
        SELECT COUNT(*) AS total FROM workspace_entities
        WHERE collection='tasks' AND ${taskDirectoryClauses(false).join(' AND ')}
        AND ${directoryField('status')} IN (${placeholders})
      `).get(...statuses).total;
    },
    queryEntities(collection, { search = '', status = '', role = '', team = '', workflow = '', project = '', archived = false, page = 1, pageSize = 20 } = {}) {
      if (!['tasks','agents','roles','teams','workflowTemplates','communicationConversations','automations','automationTriggers'].includes(collection)) throw new Error('目录无效');
      page=Number(page);pageSize=Number(pageSize);
      if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw new Error('分页参数无效');
      const clauses=['collection=?'], values=[collection];
      const field=directoryField;
      if(collection==='agents')clauses.push(`${field('status')} != 'deleted'`);
      if(collection==='communicationConversations')clauses.push(`COALESCE(${field('status')},'')!='deleted'`,`(${field('kind')}!='agent' OR EXISTS(SELECT 1 FROM workspace_entities a WHERE a.collection='agents' AND a.id=json_extract(workspace_entities.value_json,'$.targetId') AND json_extract(a.value_json,'$.status')!='deleted'))`);
      if(collection==='tasks') {
        clauses.push(...taskDirectoryClauses(archived));
        if (project === 'none') clauses.push(`${field('projectId')} IS NULL`);
        else if (project) { clauses.push(`${field('projectId')}=?`); values.push(project); }
        if(workflow && workflow!=='all'){clauses.push(`${field('workflowTemplateId')}=?`);values.push(workflow);}
      }
      if(search.trim()) {
        const keys=collection==='tasks'?['title']:collection==='roles'?['name','prompt']:['name','description','mission','capabilities'];
        clauses.push(`instr(lower(${keys.map(key=>`COALESCE(${field(key)},'')`).join("||' '||")}),?)>0`);values.push(search.trim().toLocaleLowerCase());
      }
      if (collection === 'tasks' && status === 'active') clauses.push(`${field('status')} IN ('planning','running','review')`);
      else if (collection === 'tasks' && status === 'interrupted') clauses.push(`${field('status')} IN ('failed','blocked')`);
      else if(status && status!=='all'){clauses.push(`${field('status')}=?`);values.push(status);}
      if(role){clauses.push(`EXISTS(SELECT 1 FROM json_each(value_json,'$.roleIds') WHERE value=?)`);values.push(role);}
      if(collection==='agents' && team) {
        // EXISTS keeps multi-team employees unique. Include the legacy manager
        // projection used by listTeams; inactive teams still represent membership.
        const membership=`(EXISTS(SELECT 1 FROM json_each(team_record.value_json,'$.memberAgentIds') WHERE value=workspace_entities.id) OR json_extract(team_record.value_json,'$.managerAgentId')=workspace_entities.id)`;
        if(team==='none') clauses.push(`NOT EXISTS(SELECT 1 FROM workspace_entities team_record WHERE team_record.collection='teams' AND ${membership})`);
        else {
          clauses.push(`EXISTS(SELECT 1 FROM workspace_entities team_record WHERE team_record.collection='teams' AND team_record.id=? AND ${membership})`);
          values.push(team);
        }
      }
      const where=clauses.join(' AND '), total=database.prepare(`SELECT COUNT(*) total FROM workspace_entities WHERE ${where}`).get(...values).total;
      const totalPages=Math.max(1,Math.ceil(total/pageSize));page=Math.min(page,totalPages);
      // Directories read newest first, shared by the App and CLI: tasks and
      // conversations by latest activity, configuration records by creation
      // (their write position, which edits keep; workflows carry no timestamps).
      const order=collection==='tasks' && !archived ? `${field('pinnedAt')} DESC,${field('updatedAt')} DESC,id` :collection==='tasks'?`${field(archived?'archivedAt':'updatedAt')} DESC,id`:collection==='communicationConversations'?`${field('updatedAt')} DESC,id`:NEWEST_CREATED_FIRST.has(collection)?'position DESC':'position';
      const items=database.prepare(`SELECT id FROM workspace_entities WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...values,pageSize,(page-1)*pageSize).map(row=>row.id);
      return {items,total,page,pageSize,totalPages,hasMore:page<totalPages};
    },
    queryExtensions(kind, { search = '', page = 1, pageSize = 20, excludeIds = [] } = {}) {
      return configuration.query(kind,{search,page,pageSize,excludeIds});
    },
    save(state, journal = null) {
      configuration.assertReady();
      if (journal && !journal.changes.size) {
        const uninitialized = !configuration.initialized() || Object.entries(state).some(([name, rows]) => {
          if (!Array.isArray(rows)) return false;
          if (CONFIGURATION_COLLECTIONS.has(name)) return false;
          return name === 'events' || name === 'communicationEvents' ? !cached.has(name) : !entities.has(name);
        });
        if (!uninitialized) return;
      }
      const observed = typeof onSaveDiagnostic === "function";
      const started = observed ? performance.now() : 0, phases = observed ? [] : null;
      let phase = null, phaseStarted = 0, count = 0;
      let outcome = "error", transactionOutcome = "not_started", transactionStarted = false, configurationStaged = false;
      const finishPhase = (result = "success") => {
        if (!observed || phase === null) return;
        phases.push({ phase, elapsedMs: performance.now() - phaseStarted, count, outcome: result });
        phase = null;
      };
      const startPhase = (name) => {
        if (!observed) return;
        finishPhase(); phase = name; count = 0; phaseStarted = performance.now();
      };
      try {
        startPhase("diff");
        if(!journal)for(const {name} of entityCollections.all())if(!entities.has(name))entities.set(name,new Map(entityRows.all(name).map(row=>[row.id,{position:row.position,json:row.value_json}])));
        const snapshot = { ...state }, next = new Map(), writes = [], removals = [];
        for (const key of ["events", "communicationEvents"]) {
          if (!Array.isArray(state[key])) continue;
          delete snapshot[key];
          const old = cached.get(key) || new Map(), dirty = journal?.changes.get(key);
          // A journal only describes edits since load. Snapshot-backed collections
          // still need a complete first write before the snapshot can omit them.
          const initialized = cached.has(key);
          if (journal && initialized && !dirty) {next.set(key,old);continue;}
          metadataLoaders.get(key)?.();
          const partial = initialized && dirty && !dirty.has(null);
          const entries = partial ? new Map() : new Map();
          const values = partial ? [...dirty].map(id => journal.entry(key,id)).filter(Boolean) : state[key].map((value,position)=>({value,position}));
          values.forEach(({value, position}) => {
            if (typeof value.id !== "string" || entries.has(value.id)) throw new Error("Invalid persistent event identity");
            const previous = old.get(value.id);
            const json = previous?.value === value ? previous.json : JSON.stringify(value);
            entries.set(value.id, { json, position });
            if (!previous || previous.json !== json || previous.position !== position) writes.push([key, value.id, position, json]);
            if (observed) ++count;
          });
          if (!partial) for (const id of old.keys()) if (!entries.has(id)) removals.push([key, id]);
          next.set(key, partial ? {previous:old,updates:entries} : entries);
        }
        for(const key of CONFIGURATION_COLLECTIONS)delete snapshot[key];
        if(snapshot.settings)snapshot.settings={installationId:state.settings.installationId};
        startPhase("serialize");
        const entityUpdates = new Map(), entityRemovals = [], entityWrites = [];
        for (const [name, rows] of Object.entries(snapshot)) {
          if (!Array.isArray(rows) || (!journal && rows.some(value => !value?.id))) continue;
          delete snapshot[name];
          const old = entities.get(name) || new Map(), dirty = journal?.changes.get(name);
          const initialized = entities.has(name);
          if (journal && initialized && !dirty) continue;
          metadataLoaders.get(name)?.();
          const partial = initialized && dirty && !dirty.has(null);
          const updates = new Map();
          const values = partial ? [...dirty].map(id => journal.entry(name,id)).filter(Boolean) : rows.map((value,position)=>({value,position}));
          for (const {value,position} of values) {
            const json = JSON.stringify(value), previous = old.get(value.id);
            if (updates.has(value.id)) throw new Error('Invalid persistent entity identity');
            updates.set(value.id,{json,position});
            if (!previous || previous.json!==json || previous.position!==position) entityWrites.push([name,value.id,position,json]);
          }
          if (!partial) for (const id of old.keys()) if (!updates.has(id)) entityRemovals.push([name,id]);
          entityUpdates.set(name,{old,updates,partial});
        }
        let configurationRevision=null;
        if(!configuration.initialized()||!journal||['settings',...CONFIGURATION_COLLECTIONS].some(key=>journal.changes.has(key))||!snapshotExists.get(SNAPSHOT_ID)){
          configurationRevision=configuration.stage(configurationValues(state));configurationStaged=Boolean(configurationRevision);
        }
        const json = JSON.stringify(snapshot);
        if (observed) ++count;
        startPhase("begin");
        database.exec("BEGIN IMMEDIATE");
        transactionStarted = true;
        if (observed) ++count;
        startPhase("reconcile");
        // A fresh adapter reconciles persisted rows before establishing its cache.
        const collections = readCollections.all();
        if (observed) ++count;
        for (const { name } of collections) if (!next.has(name) || !cached.has(name)) {
          removeEvents.run(name); if (observed) ++count;
          removeCollection.run(name); if (observed) ++count;
        }
        for (const key of next.keys()) { insertCollection.run(key); if (observed) ++count; }
        startPhase("delete");
        for (const args of removals) { removeEvent.run(...args); if (observed) ++count; }
        for (const args of entityRemovals) entityDelete.run(...args);
        if (!journal) for (const {name} of entityCollections.all()) if (!Object.hasOwn(state,name)) {
          database.prepare('DELETE FROM workspace_entities WHERE collection=?').run(name);
          database.prepare('DELETE FROM workspace_entity_collections WHERE name=?').run(name);
        }
        for (const name of entityUpdates.keys()) entityCollectionWrite.run(name);
        for (const args of entityWrites) entityWrite.run(...args);
        // Only tasks whose accounting facts changed are aggregated, after all Runs and Traces were written.
        for (const {task_id} of pendingUsage.all()) refreshTaskUsage(task_id);
        startPhase("upsert_events");
        for (const args of writes) { writeEvent.run(...args); if (observed) ++count; }
        if(configurationRevision)database.prepare('INSERT INTO configuration_revision VALUES(1,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision').run(configurationRevision);
        startPhase("upsert_snapshot");
        saveSnapshot.run(SNAPSHOT_ID, json, new Date().toISOString());
        if (observed) ++count;
        database.prepare('UPDATE workspace_revision SET revision=revision+1 WHERE id=1').run();
        const revision = database.prepare('SELECT revision FROM workspace_revision WHERE id=1').get().revision;
        const mark = markChange;
        for(const [name,id] of [...writes,...removals,...entityWrites,...entityRemovals])mark.run(name,id,revision);
        if (!journal) for(const [name,entries] of entities) if(!Object.hasOwn(state,name)) for(const id of entries.keys())mark.run(name,id,revision);
        startPhase("commit");
        database.exec("COMMIT");
        transactionStarted = false;
        transactionOutcome = "committed";
        if (!journal) for (const name of entities.keys()) if (!Object.hasOwn(state,name)) entities.delete(name);
        if (observed) ++count;
        for (const [key,entry] of next) if (entry.previous) { for (const [id,value] of entry.updates) entry.previous.set(id,value); next.set(key,entry.previous); }
        cached = next;
        for (const [name,{old,updates,partial}] of entityUpdates) {
          if (partial) {for (const [id,value] of updates) old.set(id,value);entities.set(name,old);} else entities.set(name,updates);
        }
        configuration.commit();
        if (entityRemovals.some(([name]) => ['tasks','runs','communicationConversations'].includes(name))) {
          try { database.exec('PRAGMA incremental_vacuum'); }
          catch (error) { error.committed = true; throw error; }
        }
        outcome = "success";
        finishPhase();
      } catch (error) {
        finishPhase("error");
        if (transactionStarted) {
          startPhase("rollback");
          try {
            database.exec("ROLLBACK");
            transactionOutcome = "rolled_back";
            if (observed) ++count;
            finishPhase();
          } catch {
            transactionOutcome = "rollback_failed";
            finishPhase("error");
          }
        }
        if(configurationStaged && transactionOutcome!=="committed")configuration.abort();
        throw error;
      } finally {
        if (observed) {
          const record = { operation: "save", outcome, elapsedMs: performance.now() - started, transactionOutcome, phases };
          // Diagnostics must never turn a committed save into a Store rollback.
          try { onSaveDiagnostic(record); } catch { /* Preserve the original save result. */ }
        }
      }
    },
    close() {
      database.close();
    }
  };
}
