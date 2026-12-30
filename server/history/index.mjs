import { workflowStatuses } from '../../client/workflow-description.mjs';
import { copyState } from '../state-journal.mjs';
import { compactStorageDatabase } from '../persistence.mjs';
import { DatabaseSync } from "node:sqlite";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";

// Callers check active status or employee membership before reading the retained messages.
export function communicationMessagePage(journal, conversationId, {before = null, limit}) {
  const window = journal.select('communicationMessages', 'conversationId', conversationId, {before, last:limit+1});
  const messages = copyState(window.slice(-limit));
  if (messages.some(row => !row.sequence)) {
    const ids = journal.select('communicationMessages', 'conversationId', conversationId, {idsOnly:true});
    const start = ids.indexOf(messages[0].id);
    messages.forEach((row, i) => { row.sequence = start + i + 1; });
  }
  return {messages, hasMore:window.length > limit, nextBefore:messages[0]?.id || null};
}

export function communicationVisibility(state, thread, message) {
  if (thread.kind === "agent") return [thread.targetId];
  if (thread.kind === "group" && thread.memberAgentIds) return thread.memberAgentIds;
  if (Array.isArray(message.visibleToAgentIds)) return message.visibleToAgentIds;
  return [...new Set([message.sender?.type === "agent" ? message.sender.id : null,
    ...(state.communicationDeliveries || []).filter(d => d.messageId === message.id).map(d => d.agentId)].filter(Boolean))];
}

const denied = () => { throw new Error("历史记录不存在或不可访问"); };
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pick = (row, keys) => Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k, row[k]]));
const actor = row => row ? pick(row,["type","id","name"]) : null;
const assigned = (task,agentId) => task.managerAgentId === agentId || task.memberAgentIds?.includes(agentId) ||
  task.memberSnapshots?.some(member => stable(member) === agentId) || stable(task.managerSnapshot) === agentId;
const stable = member => member?.sourceAgentId || member?.id;
const defaultPageLimit = 20;
const maxPageLimit = 100;
const defaultReadLength = 8000;
const maxReadLength = 16000;

const directoryTools = [
  { name: "list_tasks", description: "列出你参与的任务，返回任务 ID、名称、状态及详情查询提示。" },
  { name: "list_sessions", description: "列出你的私聊及参与的群聊，返回会话 ID、名称、类型及消息查询提示。" }
].map(tool => ({
  ...tool, annotations: {readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  _meta: {"anthropic/alwaysLoad":true},
  inputSchema: {type:"object", additionalProperties:false, properties:{
    page:{type:"integer", minimum:1, default:1},
    limit:{type:"integer", minimum:1, maximum:maxPageLimit, default:defaultPageLimit}
  }}
}));

export const resumeExecutionTool = {
  name: 'resume_execution',
  description: '仅在待验收且本轮直接收到人类明确要求继续工作、修改交付或重新派工时撤回验收。仅咨询、意图不明时不要调用。返回 status 和本轮 purpose，成功后按新职责继续执行。',
  inputSchema: { type:'object', additionalProperties:false, required:['reason'],
    properties:{ reason:{ type:'string', minLength:1, maxLength:500, description:'用户明确要求继续工作的原因' } } },
};

export const workflowNodesTool = {
  name:'update_workflow_nodes', description:'仅执行中的负责人可批量更新工作流节点状态，待验收时须先成功调用 resume_execution，返回本次写入的 nodes。未传节点不变，允许并行和返工。不派工、不改变任务状态。',
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  _meta:{"anthropic/alwaysLoad":true},
  inputSchema:{type:'object',additionalProperties:false,required:['nodes'],properties:{
    nodes:{type:'array',minItems:1,description:'节点 ID 不可重复，全部校验通过后一起生效。',items:{
      type:'object',additionalProperties:false,required:['nodeId','status'],properties:{
        nodeId:{type:'string',minLength:1,description:'取自 read_task.nodes 的 id'},
        status:{type:'string',enum:workflowStatuses,description:'pending 未开始，running 进行中，completed 已完成，skipped 已跳过，blocked 已阻塞'}
      }
    }},reason:{type:'string',minLength:1,maxLength:500}
  }}
};

const pageFields = {
  before:{type:'string',minLength:1},limit:{type:'integer',minimum:1,maximum:20,default:10}
};

const fields = {
  list_employees: ["query", "status", "page", "limit"],
  read_employee: ["agentId"],
  list_sessions: ["kind", "cursor", "limit"],
  search_private_chat: ["query", "conversationId", "after", "before", "cursor", "limit"],
  search_group_chat: ["query", "conversationId", "after", "before", "cursor", "limit"],
  search_task_activity: ["query", "taskId", "runId", "after", "before", "cursor", "limit"],
  read_conversation: ["conversationId", "cursor", "limit"],
  read_context: ["recordId", "offset", "length"],
  read_trace: ["traceId", "cursor", "limit"],
  read_artifact: ["artifactId", "offset", "length"],
  read_console: ["traceId", "runId", "conversationId", "from", "cursor", "limit"]
};
const consoleOrders = ["start", "latest"];
const numericParameter = key => {
  if (key === "page") return {type:"integer",minimum:1,description:"页码，从 1 开始。"};
  if (key === "limit") return {type:"integer",minimum:1,maximum:maxPageLimit,description:`每页记录数；默认 ${defaultPageLimit}，最多 ${maxPageLimit}。`};
  if (key === "length") return {type:"integer",minimum:1,maximum:maxReadLength,description:`单次读取字符数；默认 ${defaultReadLength}，最多 ${maxReadLength}。使用 nextOffset 继续读取。`};
  return {type:"integer",minimum:0,description:"JavaScript 字符偏移；从 0 开始。"};
};
const internalQueries = Object.entries(fields).map(([name, keys]) => ({ name,
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  _meta:{"anthropic/alwaysLoad":true},
  description: ({list_employees:"按名称、简介或能力搜索数字员工，返回成员 ID 与简介；按页读取。",read_employee:"读取一位员工的配置详情、能力和角色，复用 App/CLI 员工目录；只读，不包含登录凭据。",list_sessions:"列出平台保存的私聊、群聊和任务会话。", search_private_chat:"按字面关键词搜索全部私聊历史（包括中文）。", search_group_chat:"搜索全部群聊历史。", search_task_activity:"搜索全部任务、消息、交付、决策和执行摘要。", read_conversation:"按稳定存档顺序分页读取全部记录；私聊和群聊为发送顺序。", read_context:"按 recordId 分段读取完整原文，offset 为字符偏移。", read_trace:"分页读取 Trace 操作事件。", read_artifact:"分段读取交付快照文本，不读取当前工作目录；文件缺失或完整性校验失败会明确报错。", read_console:"只读本人控制台。conversationId（单聊或群聊）、runId（任务执行）、traceId（单次任务调用）必须且只能传一个，另两个字段直接省略，不传空字符串。默认从最新往前，下一页沿用查询条件并传 nextCursor 为 cursor。"})[name],
  inputSchema: { type:"object", additionalProperties:false, properties:Object.fromEntries(keys.map(k => [k, ["limit","offset","length","page"].includes(k) ? numericParameter(k) : k === "from" ? {type:"string",enum:consoleOrders,default:"latest",description:"start 从最早开始，latest 从最新往前。"} : name === "read_console" ? {type:"string",minLength:1} : {type:"string"}])),
    required: ({read_employee:["agentId"],read_conversation:["conversationId"],read_context:["recordId"],read_trace:["traceId"],read_artifact:["artifactId"]})[name] || [] }
}));

// Derived index only. Reconcile against authority on each query, never index runtime configuration.
const taskIds = {taskId:{type:'string',minLength:1},runId:{type:'string',minLength:1}};
export const historyTools = [
  ...directoryTools,
  ...internalQueries.filter(({name}) => ['list_employees','read_console'].includes(name)),
  ...[
    ['read_conversation','读取本人私聊或所属群的消息。沟通中默认当前会话。',{conversationId:{type:'string',minLength:1},...pageFields}],
    ['read_task','查询任务目标、状态、节点 nodes、进度和成员工作。claimed 包含本轮执行。',taskIds],
    ['read_collaboration','读取指定任务执行的公开协作记录。',{...taskIds,...pageFields}]
  ].map(([name,description,properties]) => ({
    name, description:description+(properties.taskId?' 任务内默认当前执行，跨任务指定 taskId，可选 runId。':'')+
      (properties.limit?' 默认最近 10 条，用 nextBefore 作为 before 向前翻页。':''),
    annotations:directoryTools[0].annotations, _meta:directoryTools[0]._meta,
    inputSchema:{type:'object',additionalProperties:false,properties}
  }))
];

export function historyCommands(state, { databasePath = ":memory:", journal, persistence, employeeConfiguration = row => ({id:row.id,name:row.name,description:row.description,kind:row.kind,status:row.status,capabilities:row.capabilities,systemPrompt:row.systemPrompt,roleIds:row.roleIds}) } = {}) {
  const byId = (name,id) => journal ? journal.get(name,id) : state[name]?.find(row=>row.id===id);
  let db;
  const cursorSecret = randomBytes(32);
  const signCursor = value => createHmac("sha256",cursorSecret).update(JSON.stringify(value)).digest("hex");
  let dirty = null;
  const indexedCollections = new Set(['runs','tasks','communicationConversations','communicationMessages','messages','traces','events','decisions','artifacts']);
  const unsubscribe = journal?.onCommit(changes => {
    if (dirty === null) return;
    for (const [name,ids] of changes) if (indexedCollections.has(name)) {
      if (ids.has(null) || ['tasks','communicationConversations'].includes(name)) { dirty = null; return; }
      if (!dirty.has(name)) dirty.set(name,new Set());
      for (const id of ids) dirty.get(name).add(id);
    }
  });
  function records(changed = null) {
    const result = [];
    const rows = name => changed ? [...(changed.get(name) || [])].map(id=>byId(name,id)).filter(Boolean) : state[name] || [];
    const add = (key,kind,sessionId,body,meta) => result.push({key,kind,sessionId,body:String(body || ''),...meta});
    for (const message of rows('communicationMessages')) {
      const thread = byId('communicationConversations',message.conversationId); if (!thread) continue;
      add(message.id,thread.kind==='agent'?'private':'group',thread.id,message.content,{occurredAt:message.createdAt,sender:actor(message.sender),replyToMessageId:message.replyToMessageId,coverage:thread.kind==='team'&&!message.visibleToAgentIds?'legacy_partial':'complete',title:thread.name});
    }
    const metaOf = runId => {
      const run = byId('runs',runId); if (!run) return null;
      const task = byId('tasks',run.taskId);
      return {taskId:run.taskId,runId,title:task?.title,occurredAt:run.startedAt};
    };
    for (const run of rows('runs')) {
      const task = byId('tasks',run.taskId);
      add(run.id,'task',run.id,JSON.stringify({title:task?.title,objective:task?.objective,status:run.status}),metaOf(run.id));
    }
    for (const m of rows('messages')) { const meta=metaOf(m.runId); if(meta)add(m.id,'task',m.runId,m.content,{...meta,occurredAt:m.createdAt,sender:actor(m.sender),replyToMessageId:m.replyToMessageId}); }
    for (const t of rows('traces')) {const meta=metaOf(t.runId);if(meta)add(t.id,'task',t.runId,JSON.stringify(pick(t,['id','workflowNodeId','type','status','summary','error','startedAt','endedAt','inputArtifactIds','outputArtifactIds'])),{...meta,traceId:t.id,occurredAt:t.startedAt});}
    for (const e of rows('events')) {
      const trace=byId('traces',e.data?.traceId),meta=metaOf(e.runId);
      if(meta && trace && trace.runId===e.runId && e.actor?.id===trace.agentId)add(e.id,'task',e.runId,JSON.stringify({type:e.type,message:e.message,data:e.data}),{...meta,traceId:trace.id,entityType:'trace_event',occurredAt:e.timestamp});
    }
    for (const [name,keys] of [['decisions',['summary','rationale','impact','status']],['artifacts',['id','name','path','relativePath','kind','description','sha256','status']]])
      for(const row of rows(name)){const meta=metaOf(row.runId);if(meta)add(row.id,'task',row.runId,JSON.stringify(pick(row,keys)),{...meta,occurredAt:row.createdAt||meta.occurredAt,entityType:name,traceId:row.traceId});}
    return result;
  }
  function sync() {
    if (db && journal && dirty?.size === 0 && !persistence) return;
    if (!db) {
      db = new DatabaseSync(databasePath === ":memory:" ? ":memory:" : `${databasePath}.history.sqlite`);
      if (databasePath !== ":memory:") chmodSync(`${databasePath}.history.sqlite`,0o600);
      db.exec("PRAGMA auto_vacuum=INCREMENTAL");
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE, kind TEXT, session TEXT, body TEXT, json TEXT); CREATE TABLE IF NOT EXISTS visibility(record INTEGER, agent TEXT, PRIMARY KEY(record,agent)); CREATE INDEX IF NOT EXISTS visible_agent ON visibility(agent,record); CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(body, tokenize='trigram');");
      db.exec("CREATE TABLE IF NOT EXISTS record_index(id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, kind TEXT, session TEXT, task TEXT, run TEXT, occurred REAL, title TEXT); CREATE INDEX IF NOT EXISTS history_session ON record_index(session,id); CREATE INDEX IF NOT EXISTS history_run ON record_index(run,id); CREATE INDEX IF NOT EXISTS history_task ON record_index(task,id);");
      db.exec("CREATE INDEX IF NOT EXISTS history_fingerprint_cover ON record_index(id,fingerprint)");
      db.exec("CREATE TABLE IF NOT EXISTS history_watermark(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL)");
    }
    const revision = persistence?.revision(), metadataSessions=new Map(), removedSessions=new Set();
    if (persistence) {
      const watermark=db.prepare('SELECT revision FROM history_watermark WHERE id=1').get()?.revision;
      if(watermark!==undefined && watermark<=revision) {
        dirty=new Map();
        for(const {collection,id} of persistence.changesSince(watermark)) if(indexedCollections.has(collection)) {
          if(!dirty.has(collection))dirty.set(collection,new Set());dirty.get(collection).add(id);
        }
        if(!dirty.size){if(watermark!==revision)db.prepare('UPDATE history_watermark SET revision=? WHERE id=1').run(revision);return;}
        if(dirty.has('communicationConversations')) {
          for(const id of dirty.get('communicationConversations')){const thread=journal.get('communicationConversations',id);if(thread)metadataSessions.set(id,thread.name);else removedSessions.add(id);}
          dirty.delete('communicationConversations');
        }
        if(dirty.has('tasks')) {
          const taskIds=dirty.get('tasks');dirty.delete('tasks');
          if(!dirty.has('runs'))dirty.set('runs',new Set());
          for(const taskId of taskIds) {
            for(const run of journal.select('runs','taskId',taskId)){dirty.get('runs').add(run.id);metadataSessions.set(run.id,journal.get('tasks',taskId)?.title||'');}
          }
        }
      } else dirty=null;
    }
    const allOld = "SELECT r.id,r.key,i.fingerprint FROM records r LEFT JOIN record_index i INDEXED BY history_fingerprint_cover ON i.id=r.id";
    const old = new Map((dirty ? [...dirty.values()].flatMap(ids=>[...ids]).map(key=>db.prepare(allOld+" WHERE r.key=?").get(key)).filter(Boolean) : db.prepare(allOld).all()).map(r=>[r.key,r]));
    // Only pre-fingerprint indexes require a one-time body comparison. Batch the
    // legacy read instead of doing one random disk lookup for every stored row.
    const legacy = [...old.values()].some(row => row.fingerprint == null)
      ? new Map(db.prepare("SELECT r.id,r.json FROM records r LEFT JOIN record_index i ON i.id=r.id WHERE i.id IS NULL").all().map(row => [row.id,row.json]))
      : null;
    db.exec("BEGIN");
    try {
      for(const [session,title] of metadataSessions){
        db.prepare("UPDATE record_index SET title=?,fingerprint='' WHERE session=? AND title IS NOT ?").run(title,session,title);
        db.prepare("UPDATE records SET json=json_set(json,'$.title',?) WHERE session=? AND json_extract(json,'$.title') IS NOT ?").run(title,session,title);
      }
      for(const session of removedSessions)for(const row of db.prepare('SELECT id,key FROM records WHERE session=?').all(session))old.set(row.key,row);
      for (const record of records(dirty)) {
        const json = JSON.stringify(record), fingerprint = createHash("sha256").update(json).digest("hex"), previous = old.get(record.key); old.delete(record.key);
        if (previous?.fingerprint === fingerprint) continue;
        let id = previous?.id;
        // One-time legacy backfill compares the existing row, but must not rebuild
        // unchanged FTS bodies merely because the compact metadata is absent.
        const unchangedLegacy = previous && previous.fingerprint == null && legacy?.get(id) === json;
        if (!unchangedLegacy) {
          if (id) { db.prepare("UPDATE records SET kind=?,session=?,body=?,json=? WHERE id=?").run(record.kind,record.sessionId,record.body,json,id); db.prepare("DELETE FROM visibility WHERE record=?").run(id); db.prepare("DELETE FROM search WHERE rowid=?").run(id); }
          else id = Number(db.prepare("INSERT INTO records(key,kind,session,body,json) VALUES(?,?,?,?,?)").run(record.key,record.kind,record.sessionId,record.body,json).lastInsertRowid);

          db.prepare("INSERT INTO search(rowid,body) VALUES(?,?)").run(id,record.body);
        }
        const occurred = Date.parse(record.occurredAt);
        db.prepare("INSERT INTO record_index VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,kind=excluded.kind,session=excluded.session,task=excluded.task,run=excluded.run,occurred=excluded.occurred,title=excluded.title").run(id,fingerprint,record.kind,record.sessionId,record.taskId ?? null,record.runId ?? null,Number.isFinite(occurred) ? occurred : null,record.title ?? null);
      }
      if(dirty?.has('runs')) for(const id of dirty.get('runs')) if(!journal.get('runs',id))
        for(const row of db.prepare('SELECT id,key FROM records WHERE session=?').all(id)) old.set(row.key,row);
      for (const row of old.values()) { db.prepare("DELETE FROM records WHERE id=?").run(row.id); db.prepare("DELETE FROM record_index WHERE id=?").run(row.id); db.prepare("DELETE FROM visibility WHERE record=?").run(row.id); db.prepare("DELETE FROM search WHERE rowid=?").run(row.id); }
      if(persistence)db.prepare('INSERT INTO history_watermark VALUES(1,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision').run(revision);
      db.exec("COMMIT");
      if(journal) dirty = new Map();
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    if (old.size) db.exec("PRAGMA incremental_vacuum");
  }
  function validate(tool,args) {
    if (!Object.hasOwn(fields,tool) || !args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(k => !fields[tool].includes(k))) throw new Error("历史查询参数无效");
    for (const [k,v] of Object.entries(args)) if (["limit","offset","length","page"].includes(k) ? !Number.isSafeInteger(v) || v < (k === "offset" ? 0 : 1) : typeof v !== "string" || v.length > (k === "query" ? 200 : 2000)) throw new Error("历史查询参数无效");
    for (const required of internalQueries.find(t => t.name === tool).inputSchema.required) if (!args[required]) throw new Error("缺少历史查询标识");
    for (const k of ["after","before"]) if (args[k] && !Number.isFinite(Date.parse(args[k]))) throw new Error("历史查询日期无效");
    if ((args.limit ?? defaultPageLimit) > maxPageLimit) throw new Error(`历史查询页大小超限：limit 最多 ${maxPageLimit}`);
    if ((args.length ?? defaultReadLength) > maxReadLength) throw new Error(`历史查询页大小超限：length 最多 ${maxReadLength}`);
    if (args.kind && !["private","group","task"].includes(args.kind)) throw new Error("历史会话类型无效");
    if (tool === "read_console") {
      const ids = ['runId','conversationId','traceId'].filter(key=>Object.hasOwn(args,key));
      if (!ids.length) throw new Error("缺少历史查询标识");
      if (ids.length !== 1 || !args[ids[0]].trim() || (args.from !== undefined && !consoleOrders.includes(args.from))) throw new Error("历史查询参数无效");
    }
  }
  function authorized(agentId,key) {
    const row = db.prepare("SELECT json FROM records WHERE key=?").get(key);
    return row ? JSON.parse(row.json) : denied();
  }
  // Own console only: native working records stay isolated between members.
  // Rows are ordered and authorized here; the bridge reads the redacted bodies
  // from Run Files and keeps each page within the character budget.
  // Task audit lines carry an "<actor> · <provider event>: " envelope; keep the text.
  const consoleMessage = (event, task) => {
    const text = String((task ? event.message : event.content) || ""), marker = ` · ${event.data?.providerEventType}: `;
    return task && event.type === "runtime.event" && text.includes(marker) ? text.slice(text.indexOf(marker) + marker.length) : text;
  };
  function consoleReview(agentId, args) {
    if (!persistence) throw new Error("当前入口未配置控制台读取");
    const trace = args.traceId ? byId("traces",args.traceId) : null;
    if (args.traceId && !trace) denied();
    const runId = trace?.runId ?? args.runId;
    const latest = args.from !== "start", task = Boolean(runId);
    let scope, actorIds, executions = null;
    if (task) {
      const run = byId("runs",runId); if (!run) denied();
      actorIds = [...new Set((run.participants || []).filter(member => member.type === "agent" && stable(member) === agentId).map(member => member.id))];
      if (!actorIds.length || (trace && !actorIds.includes(trace.agentId))) denied();
      scope = {kind:"task",...(trace && {traceId:trace.id}),runId:run.id,taskId:run.taskId,title:byId("tasks",run.taskId)?.title || null};
      if (!args.cursor) {
        const traces = trace ? [trace] : (journal ? journal.select("traces","runId",run.id) : state.traces.filter(row=>row.runId===run.id)).filter(row => actorIds.includes(row.agentId));
        executions = {total:traces.length,items:traces.slice(-30).map(row => ({traceId:row.id,purpose:row.type,workflowNodeId:row.workflowNodeId,status:row.status,startedAt:row.startedAt,endedAt:row.endedAt || null,
          ...(row.runtime ? {runtime:pick(row.runtime,["provider","model"])} : {}), ...(row.summary ? {summary:String(row.summary).slice(0,600)} : {}), ...(row.error ? {error:String(row.error).slice(0,300)} : {})}))};
      }
    } else {
      const thread = byId("communicationConversations",args.conversationId); if (!thread) denied();
      const member = thread.kind === "agent" ? thread.targetId === agentId : (thread.memberAgentIds || []).includes(agentId);
      if (!member && !thread.sessions?.[agentId]) denied();
      actorIds = [agentId];
      scope = {kind:thread.kind === "agent" ? "private" : "group",conversationId:thread.id,title:thread.name || null};
    }
    const signature = digest({agentId,tool:"read_console",filter:{runId:runId || null,traceId:args.traceId || null,conversationId:args.conversationId || null,from:latest ? "latest" : "start"}});
    let boundary = null, high = null;
    if (args.cursor) {
      try { const {mac,...c} = JSON.parse(Buffer.from(args.cursor,"base64url").toString()); if (mac !== signCursor(c) || c.signature !== signature || !Number.isSafeInteger(c.boundary) || !Number.isSafeInteger(c.high)) throw new Error(); boundary=c.boundary; high=c.high; } catch { throw new Error("历史游标无效，请从第一页重新查询"); }
    }
    const page = persistence.consoleReviewPage({runId:runId || null,traceId:args.traceId || null,conversationId:args.conversationId || null,actorIds,boundary,high,descending:latest,limit:args.limit || defaultPageLimit});
    const continueAfter = position => { const next = {signature,boundary:position,high:page.high}; return Buffer.from(JSON.stringify({...next,mac:signCursor(next)})).toString("base64url"); };
    const items = page.rows.map(({position,event}) => {
      const data = event.data || {}, body = data.auditVersion === 2 && data.providerEventType !== "prompt.snapshot" && (task ? event.type === "runtime.event" : !["started","completed","failed","cancelled","session_reset"].includes(event.type) && !event.type.startsWith("session."));
      return {position,eventId:event.id,occurredAt:event.timestamp || event.createdAt,
        ...(task ? {traceId:data.traceId || null} : {deliveryId:event.deliveryId,attempt:event.attempt}),
        kind:body ? data.presentation || "system" : "lifecycle", type:body ? data.providerEventType || event.type : event.type,
        ...(typeof data.toolName === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(data.toolName) ? {toolName:data.toolName} : {}), ...(["running","completed","failed"].includes(data.status) ? {status:data.status} : {}),
        message:consoleMessage(event,task).slice(0,600), hasContent:Boolean(data.contentRef)};
    });
    // Keep storage order so a content-size cutoff can resume at the last emitted event.
    const lastPosition = page.rows.at(-1)?.position;
    const visible = items.map(({position,...item}) => ({...item,next:continueAfter(position)}));
    return {scope,...(executions ? {executions} : {}),order:latest ? "newest_first" : "oldest_first",items:visible,hasMore:page.hasMore,nextCursor:page.hasMore && lastPosition !== undefined ? continueAfter(lastPosition) : null,coverage:"own_console_only"};
  }
  function publicRecord(record, max = 8000, offset = 0) {
    const {visible,body,key,sessionId,...meta} = record;
    const content = body.slice(offset,offset+max);
    return {...meta,recordId:key,conversationId:sessionId,content,offset,totalCharacters:body.length,hasPrevious:offset>0,complete:offset===0&&content.length===body.length,hasMore:offset+content.length<body.length,nextOffset:offset+content.length<body.length ? offset+content.length : null};
  }
  return {
    employeeHistoryDetail(agentId, tool, args, context = {}) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('历史查询参数无效');
      if (tool === 'read_conversation') {
        args = {conversationId:context.conversationId,...args};
      } else {
        args = {taskId:context.taskId,...args};
        if (context.runId && args.taskId === context.taskId && !Object.hasOwn(args,'runId')) args.runId = context.runId;
      }
      const schema = historyTools.find(entry => entry.name === tool)?.inputSchema;
      if (!['read_task','read_collaboration','read_conversation'].includes(tool) ||
          !args[tool === "read_conversation" ? "conversationId" : "taskId"] || Object.entries(args).some(([key,value]) =>
            !Object.hasOwn(schema.properties,key) || (key === 'limit' ? !Number.isSafeInteger(value) || value < 1 || value > 20 : typeof value !== 'string' || !value))) {
        throw Error('历史查询参数无效');
      }
      if (!state.agents.some(agent => agent.id === agentId)) denied();
      const page = {limit:args.limit ?? 10,...(args.before ? {before:args.before} : {})};
      if (tool === 'read_conversation') {
        const thread = byId('communicationConversations',args.conversationId);
        if (!thread || (thread.kind === 'agent' ? thread.targetId !== agentId : !thread.memberAgentIds?.includes(agentId))) denied();
        const {messages,hasMore,nextBefore} = communicationMessagePage(journal,thread.id,page);
        return {conversationId:thread.id,hasMore,nextBefore:hasMore ? nextBefore : null,
          items:messages.map(row => ({...pick(row,['id','sequence','createdAt','content','replyToMessageId']),sender:actor(row.sender)}))};
      }
      const task = byId('tasks',args.taskId);
      if (!task) denied();
      const member = run => run.participants?.find(row => row.type === 'agent' && stable(row) === agentId);
      const run = args.runId ? byId('runs',args.runId) : state.runs.filter(row => row.taskId === task.id && member(row) && !row.removedParticipantIds?.includes(member(row).id))
        .sort((a,b) => b.startedAt.localeCompare(a.startedAt))[0];
      if (args.runId && (!run || run.taskId !== task.id || !member(run))) denied();
      if (!run && !assigned(task,agentId)) denied();
      const base = {taskId:task.id,runId:run?.id ?? null};
      if (tool === 'read_collaboration') return {...base,...(run
        ? this.currentTaskQuery(run.id,task.id,member(run).id,tool,page)
        : {items:[],hasMore:false,nextBefore:null})};
      return {...base,...pick(task,['title','objective','status']),...(run &&
        this.currentTaskQuery(run.id,task.id,member(run).id,tool,{}))};
    },
    employeeHistoryList(agentId, tool, args = {}) {
      if (!directoryTools.some(entry => entry.name === tool) || !args || typeof args !== "object" || Array.isArray(args) ||
          Object.keys(args).some(key => !["page","limit"].includes(key))) throw new Error("历史查询参数无效");
      if (!state.agents.some(agent => agent.id === agentId)) denied();
      const {page = 1, limit = defaultPageLimit} = args;
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > maxPageLimit) throw new Error("历史查询分页无效");
      let rows;
      if (tool === "list_tasks") {
        const participation = new Map();
        for (const run of state.runs) {
          if (run.participants?.some(member => member.type === "agent" && stable(member) === agentId)) {
            const previous = participation.get(run.taskId);
            if (!previous || run.startedAt > previous.startedAt) participation.set(run.taskId, run);
          }
        }
        rows = state.tasks.filter(task => participation.has(task.id) || assigned(task,agentId)).map(task => {
          const run = participation.get(task.id);
          return {taskId:task.id, title:task.title, status:task.status, runId:run?.id || null,
            updatedAt:task.updatedAt || run?.startedAt || task.createdAt};
        });
      } else {
        rows = state.communicationConversations.filter(thread => thread.kind === "agent" ? thread.targetId === agentId :
          thread.memberAgentIds?.includes(agentId) || Object.hasOwn(thread.sessions || {}, agentId)).map(thread => ({
          conversationId:thread.id, title:thread.name, kind:thread.kind === "agent" ? "private" : "group",
          updatedAt:thread.updatedAt || thread.createdAt
        }));
      }
      rows.sort((a,b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) ||
        (a.taskId || a.conversationId).localeCompare(b.taskId || b.conversationId));
      const offset = (page - 1) * limit;
      return {items:rows.slice(offset, offset + limit), page, limit, hasMore:offset + limit < rows.length, detailTool:tool === "list_tasks" ? "read_task" : "read_conversation"};
    },
    historyQuery(agentId,tool,args = {}) {
      validate(tool,args);
      if (!state.agents.some(a => a.id === agentId)) denied();
      if (tool === "list_employees" || tool === "read_employee") {
        const catalog=state.agents.filter(item=>item.status!=="deleted");
        if(tool==="read_employee") {
          const employee=catalog.find(item=>item.id===args.agentId);if(!employee)throw new Error("历史查询员工不存在");
          return {employee:employeeConfiguration(employee),roles:(employee.roleIds || []).map(id=>state.roles.find(role=>role.id===id)).filter(Boolean).map(({id,name,prompt})=>({id,name,prompt}))};
        }
        if(args.status && !["active","inactive"].includes(args.status))throw new Error("历史查询员工状态无效");
        const query=(args.query || "").trim().toLowerCase(),page=args.page || 1,limit=args.limit || defaultPageLimit;
        const found=catalog.filter(item=>(!args.status || item.status===args.status) && (!query || [item.name,item.description,...(item.capabilities || [])].join(" ").toLowerCase().includes(query)));
        return {items:found.slice((page-1)*limit,page*limit).map(item=>pick(employeeConfiguration(item),["id","name","kind","description","capabilities","status"])),page,limit,total:found.length,hasMore:page*limit<found.length};
      }
      if (tool === "read_console") return consoleReview(agentId,args);
      sync();
      if (tool === "read_context") {
        const event = journal?journal.get('events',args.recordId):state.events.find(e=>e.id===args.recordId);
        if (event) {
          const trace = journal?journal.get('traces',event.data?.traceId):state.traces.find(t=>t.id===event.data?.traceId);
          if(trace && (trace.runId!==event.runId||trace.agentId!==event.actor?.id))denied();
          if (!trace) denied();
          authorized(agentId,trace.id);
          return publicRecord({key:event.id,kind:"trace_event",sessionId:trace.runId,occurredAt:event.timestamp,body:JSON.stringify({type:event.type,message:event.message,data:event.data})},args.length || defaultReadLength,args.offset || 0);
        }
        return publicRecord(authorized(agentId,args.recordId),args.length || defaultReadLength,args.offset || 0);
      }
      if (tool === "read_artifact") {
        const record = authorized(agentId,args.artifactId);
        if (record.entityType !== "artifacts") denied();
        return publicRecord(record);
      }
      const {cursor,...filter} = args, signature = digest({agentId,tool,filter});
      let after = 0, high;
      if (cursor) {
        try { const {mac,...c} = JSON.parse(Buffer.from(cursor,"base64url").toString()); if (mac !== signCursor(c) || c.signature !== signature || !Number.isSafeInteger(c.after) || !Number.isSafeInteger(c.high) || c.after<0 || c.high<c.after) throw new Error(); after=c.after; high=c.high; } catch { throw new Error("历史游标无效，请从第一页重新查询"); }
      }
      let rows;
      if (tool === "read_trace") {
        const record = authorized(agentId,args.traceId);
        if (record.key !== record.traceId) denied();
        const trace = journal?journal.get('traces',args.traceId):state.traces.find(t => t.id === args.traceId);
        if(persistence){const result=persistence.historyTracePage(trace,{after,high,limit:args.limit||defaultPageLimit});high=result.high;rows=result.rows.map(({id,event:e})=>({id,record:{key:e.id,kind:'trace_event',sessionId:trace.runId,occurredAt:e.timestamp,body:JSON.stringify({type:e.type,message:e.message,data:e.data})}}));}
        else {
          rows=state.events.filter(e=>e.runId===trace.runId&&e.actor?.id===trace.agentId&&e.data?.traceId===trace.id).map((e,i)=>({id:i+1,record:{key:e.id,kind:'trace_event',sessionId:trace.runId,occurredAt:e.timestamp,body:JSON.stringify({type:e.type,message:e.message,data:e.data})}}));
          high??=rows.at(-1)?.id||0;
        }
      } else {
        const clauses = ["1=1"], values = [];
        const kind = ({search_private_chat:"private",search_group_chat:"group",search_task_activity:"task"})[tool] || args.kind;
        if (kind) { clauses.push("i.kind=?"); values.push(kind); }
        if (args.conversationId) { clauses.push("i.session=?"); values.push(args.conversationId); }
        for (const [argument,column] of [["taskId","task"],["runId","run"]]) if (args[argument]) { clauses.push(`i.${column}=?`); values.push(args[argument]); }
        if (args.after) { clauses.push("i.occurred>=?"); values.push(Date.parse(args.after)); }
        if (args.before) { clauses.push("i.occurred<=?"); values.push(Date.parse(args.before)); }
        for (const term of (args.query || "").toLowerCase().split(/\s+/u).filter(Boolean)) {
          clauses.push("EXISTS (SELECT 1 FROM records r WHERE r.id=i.id AND instr(lower(r.body),?)>0)"); values.push(term);
          if ([...term].length >= 3 && /^[\p{L}\p{N}]+$/u.test(term)) { clauses.push("i.id IN (SELECT rowid FROM search WHERE search MATCH ?)"); values.push('"'+term+'"'); }
        }
        const sessions = tool === "list_sessions";
        const candidates = `SELECT ${sessions ? "MIN(i.id) AS id" : "i.id"} FROM record_index i WHERE ${clauses.join(" AND ")}${sessions ? " GROUP BY i.session" : ""}`;
        // High water and page bounds are applied before loading any record JSON.
        if (high === undefined || tool === "read_conversation") {
          const currentHigh = db.prepare(`SELECT MAX(id) AS high FROM (${candidates})`).get(...values).high || 0;
          if (tool === "read_conversation" && !currentHigh) denied();
          high ??= currentHigh;
        }
        const pageIds = `SELECT id FROM (${candidates}) WHERE id>? AND id<=? ORDER BY id LIMIT ?`;
        const pageValues = [...values,after,high,(args.limit || defaultPageLimit)+1];
        rows = sessions
          ? db.prepare(`SELECT i.id,i.session,i.kind,i.title FROM record_index i JOIN (${pageIds}) p ON p.id=i.id ORDER BY i.id`).all(...pageValues).map(r => ({id:r.id,record:{sessionId:r.session,kind:r.kind,...(r.title === null ? {} : {title:r.title})}}))
          : db.prepare(`SELECT r.id,r.json FROM records r JOIN (${pageIds}) p ON p.id=r.id ORDER BY r.id`).all(...pageValues).map(r => ({id:r.id,record:JSON.parse(r.json)}));
      }
      const remaining = rows.filter(r => r.id>after && r.id<=high), page = [], items = [];
      let characters = 0;
      const project = record => {
        if (tool === "list_sessions") return {conversationId:record.sessionId,kind:record.kind,title:record.title};
        const searching = tool.startsWith("search_"), term = (args.query || "").trim().toLowerCase().split(/\s+/u)[0];
        return publicRecord(record,searching ? 600 : defaultReadLength,searching && term ? Math.max(0,record.body.toLowerCase().indexOf(term)-120) : 0);
      };
      for (const row of remaining.slice(0,args.limit || defaultPageLimit)) {
        const item = project(row.record), size = JSON.stringify(item).length;
        if (items.length && characters+size>24000) break;
        items.push(item); page.push(row); characters+=size;
      }
      const hasMore = remaining.length>page.length, next = {signature,after:page.at(-1)?.id || after,high};
      return {items,hasMore,nextCursor:hasMore ? Buffer.from(JSON.stringify({...next,mac:signCursor(next)})).toString("base64url") : null,coverage:"authorized_records_only"};
    },
    historyArtifact(agentId,artifactId) {
      this.historyQuery(agentId,"read_artifact",{artifactId});
      const artifact = journal?journal.get('artifacts',artifactId):state.artifacts.find((item) => item.id === artifactId);
      if (artifact?.contentPurgedAt) throw new Error("内容已在存储清理中移除");
      if (!artifact?.storagePath) denied();
      return { storagePath: artifact.storagePath, sha256: artifact.sha256, bytes: artifact.bytes };
    },
    historyArtifactPath(agentId,artifactId) { return this.historyArtifact(agentId,artifactId).storagePath; },
    // Compact an existing index even when it has not been queried since startup.
    compactHistoryDatabase() {
      const path = databasePath === ':memory:' ? databasePath : databasePath+'.history.sqlite';
      return compactStorageDatabase(path,db);
    },
    closeHistory() { unsubscribe?.(); db?.close(); db = undefined; }
  };
}
