import { TASK_ATTENTION_STATUSES } from "../client/console-projections.mjs";
import { RUNTIME_IDS } from "../client/runtime-providers.mjs";
import { automationCommands } from "./automations.mjs";
import { communicationCommands, runtimeConnectionKey, sessionHandover } from "./communication-store.mjs";
import { executionLogs } from "./execution-logs.mjs";
import { historyCommands } from "./history/index.mjs";
import { createSqlitePersistence } from "./persistence.mjs";
import { pendingProviderRetry } from "./provider-retry.mjs";
import { timelineQuery, timelineRows } from "./run-timeline.mjs";
import { createStateJournal } from "./state-journal.mjs";
import { createCatalogContext } from "./store/catalog-context.mjs";
import { employeeCommands, roleCommands, settingsCommands, teamCommands, workflowCommands } from "./store/catalog.mjs";
import { collaborationCommands, messageCommands } from "./store/collaboration.mjs";
import { dispatchCommands } from "./store/dispatch.mjs";
import { extensionCommands } from "./store/extensions.mjs";
import { initialWorkspaceState, restoreLegacyRuns } from "./store/initial-state.mjs";
import { memberSessionCommands } from "./store/member-sessions.mjs";
import { runCommands } from "./store/runs.mjs";
import { canonicalJson, clone, consoleAuditProjection, id, now, text } from "./store/shared.mjs";
import { acceptanceCommands, taskCommands, taskDeletionCommands } from "./store/tasks.mjs";
import { usageReport } from "./usage.mjs";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";




// Clear execution history using a dedicated persistence handle.
export function clearWorkspaceHistory(databasePath, configurationDirectory) {
  const persistence = createSqlitePersistence(databasePath, {configurationDirectory});
  try {
    persistence.clearExecutionCollections([
      'tasks', 'runs', 'traces', 'artifacts', 'messages', 'decisions', 'dispatches', 'runAttachments',
      'automationTriggers', 'communicationConversations', 'communicationDeliveries',
      'communicationMessages', 'communicationEvents', 'communicationAttachments', 'consultationThreads'
    ]);
  } finally { persistence.close(); }
}

// Assemble the Store around a single journal, transaction and notification boundary.
export function createStore({ databasePath = process.env.BATON_DB_PATH || ":memory:", workspaceRoot = null, workspaceRootAuthoritative=false,
  onSaveDiagnostic, onLoadDiagnostic, onAttentionWaitStart, configurationDirectory, configurationPublish, runtimeInstalled = () => true } = {}) {
  if (workspaceRoot !== null && (!isAbsolute(workspaceRoot) || resolve(workspaceRoot) === "/")) throw new Error("系统工作根目录必须是非根绝对目录");
  const persistence = createSqlitePersistence(databasePath, { onSaveDiagnostic, onLoadDiagnostic, configurationDirectory, configurationPublish }), loaded = persistence.load({lazy:true});
  const initialState = initialWorkspaceState(loaded, persistence);
  const journal = createStateJournal(initialState), state = journal.state;
  state.roles ||= [];
  // Current configuration uses ordered roleIds. Immutable historical snapshots
  // retain their own singular/plural shape and are never resolved against live roles.
  if(state.agents.some(employee=>employee.roleId)){
    persistence.close();throw new Error('旧员工 roleId 配置已废弃；请在旧版本解除角色绑定后升级，或显式重新初始化配置。不会自动迁移或清除数据。');
  }
  state.runAttachments ||= [];
  state.dispatches ||= [];
  state.extensionRemovals ||= [];
  state.extensionCatalog ||= [];
  state.settings ||= {};
  state.settings.installationId ||= randomUUID();
  // Provider slots are permanent; IDs remain stable for employee references.
  state.settings.runtimeProfiles ||= [];
  const catalog = createCatalogContext(state, journal, runtimeInstalled);
  const { getAgent, employeeConfiguration, effectiveRuntime, withRoleSnapshot, roleView, profiles, ensureProfile, bindRuntime, teamMembers } = catalog;
  for (const provider of RUNTIME_IDS) {
    if (profiles().filter(item => item.provider === provider).length > 1) throw new Error(`Runtime ${provider} 存在多项旧配置，请先合并为每种 Provider 一项；不会自动迁移或重置数据`);
    ensureProfile({ provider });
  }
  for (const employee of state.agents.filter(item => item.status !== "deleted")) employee.runtime = bindRuntime(employee.runtime);
  for (const employee of state.agents) { employee.kind ||= employee.system ? "manager" : "business"; employee.systemPrompt ??= employee.description || ""; employee.roleIds ??= []; delete employee.roleId; delete employee.role; }
  restoreLegacyRuns(loaded, state, journal, withRoleSnapshot);
  persistence.save(state, loaded?.settings?.installationId ? journal : null); journal.commit();
  if(!loaded?.settings?.installationId)Object.assign(initialState,persistence.load({lazy:true}));
  let transactionDepth = 0;
  const pendingEvents = [], pendingNotifications = [];
  // Remember the exact transition even if a pause and resume occur between two reminder checks.
  const waitStarts = new Map();
  // Delivery observers run after the outer transaction commits.
  function deliverWaitStart(wait) {
    try { onAttentionWaitStart?.(wait); } catch { /* Notification state cannot change a committed Run. */ }
  }
  function beginWait(runId,status,since) {
    const wait = {runId,status,since:Date.parse(since)};
    if (transactionDepth) waitStarts.set(runId,wait);
    else deliverWaitStart(wait);
  }
  const notificationListeners = new Set();
  const deliverNotification = notice => { for (const listener of notificationListeners) { try { listener(clone(notice)); } catch { /* Presentation cannot roll back business state. */ } } };
  const notify = notice => { if(transactionDepth)pendingNotifications.push(notice);else deliverNotification(notice); };
  const listeners = new Set(),
    save = () => {
      if (!transactionDepth) {
        persistence.save(state, journal);
        journal.commit();
      }
    },
    getTeam = (value) => journal.get("teams", value),
    getTask = (value) => journal.get("tasks", value),
    getRun = (value) => journal.get("runs", value),
    getTrace = (value) => journal.get("traces", value),
    getRole = (value) => journal.get("roles", value);
  const taskRuns = taskId => journal.select('runs','taskId',taskId).sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||(journal.entry('runs',b.id).position-journal.entry('runs',a.id).position));
  const runAgent = (current, agentId) => current?.participants?.find((item) => item.type === "agent" && item.id === agentId && !(current.removedParticipantIds || []).includes(item.id)) || (current?.manager?.id === agentId ? current.manager : null);
  // Identity, duties and role text stay frozen for a Run. From the next turn the
  // Runtime follows the employee once its selected connection differs from the one
  // frozen into the task; an unchanged employee keeps the frozen (or task-level)
  // Runtime. The comparison uses the user-selected connection identity
  // (provider/model/profile/effort and extension selection), not the executable
  // path: the executable is resolved from the shared profile at load time and is
  // not part of what the user picked. Deleted employees and an invalid live
  // configuration keep the frozen value.
  const connectionIdentity = value => canonicalJson({ provider: value?.provider || "claude-code", model: value?.model || "", profile: value?.profile || "", effort: value?.effort || "", extensionSelection: value?.extensionSelection || null });
  const followedRuntime = (employeeId, frozenRuntime, runRuntime = frozenRuntime) => {
    const employee = getAgent(employeeId);
    if (!employee || employee.status === "deleted") return runRuntime;
    let live;
    try { live = effectiveRuntime(employee); } catch { return runRuntime; }
    return connectionIdentity(live) === connectionIdentity(frozenRuntime) ? runRuntime : live;
  };
  const currentRunAgent = (current, agentId) => {
    const member = runAgent(current, agentId);
    if (!member) return member;
    const frozen = member.id === current.manager?.id ? getTask(current.taskId)?.managerSnapshot?.runtime : member.runtime;
    const runtime = followedRuntime(member.sourceAgentId || member.id, frozen || member.runtime, member.runtime);
    return runtime === member.runtime ? member : { ...member, runtime };
  };
  const addEvent = ({ type, runId = null, actor = { type: "system", name: "Baton" }, message, data = {} }, recordId = id("evt")) => { const item = { id: recordId, type, runId, timestamp: now(), actor: clone(actor), message: text(message, "事件说明"), data: clone(data) }; state.events.push(item); save();
    if (type === 'run.completed' && data.completion !== 'automatic') {
      const task=getTask(getRun(runId)?.taskId);
      if(task)notify({id:item.id,type,runId,taskId:task.id,title:task.title});
    }
    if (transactionDepth) pendingEvents.push(item); else listeners.forEach((listener) => listener(clone(item))); return item; };
  const definition = (current, nodeId) => getTask(current.taskId)?.workflowSnapshot?.nodes.find((item) => item.id === nodeId); const assertNode = (current, nodeId) => { if (!definition(current, nodeId)) throw new Error("工作流节点不存在"); };
  // Include public scheduling metadata only while the delivery is waiting.
  function dispatchView(item) {
    const autoRetry = pendingProviderRetry(item);
    return autoRetry ? { ...item, autoRetry } : item;
  }
  // A task can have several recipients waiting. Surface the earliest due retry.
  function runAutoRetry(run, after = -Infinity) {
    if (!run || !["planning", "running", "review"].includes(run.status)) return null;
    return journal.select("dispatches", "runId", run.id).map(pendingProviderRetry)
      .filter(retry => retry && Date.parse(retry.nextRetryAt) > after).sort((a, b) => a.nextRetryAt.localeCompare(b.nextRetryAt))[0] || null;
  }
  function collaborationWorkspace(current, selected) {
    const runId = current.id;
    const included = new Map(selected.map(id => [id, journal.get('messages', id)]));
    for(const item of [...included.values()]) {
      if(item.replyToMessageId){const question=journal.get('messages',item.replyToMessageId);if(question?.runId===runId)included.set(question.id,question);}
    }
    for (const id of persistence.collaborationAnswers(runId,selected)) included.set(id,journal.get('messages',id));
    const context=persistence.collaborationContext(runId,[...included.keys()],[...included.values()].map(item=>item.traceId).filter(Boolean));
    const dispatches=context.dispatchIds.map(id=>journal.get('dispatches',id)),events=context.eventIds.map(id=>journal.get('events',id));
    const traces=new Map([...included.values()].filter(item=>item.traceId).map(item=>[item.traceId,getTrace(item.traceId)]));
    for(const delivery of dispatches)for(const id of delivery.traceIds||[]){const trace=getTrace(id);if(trace)traces.set(id,trace);}
    return {
      run: { id:runId, participants:current.participants, manager:current.manager, task:{kind:getTask(current.taskId).kind,workflowSnapshot:getTask(current.taskId).workflowSnapshot} },
      messages:[...included.values()], dispatches:dispatches.map(dispatchView), traces:[...traces.values()].filter(Boolean), events,
      acceptanceFiles:Object.fromEntries(events.filter(e=>e.type==='run.awaiting_acceptance').map(e=>[e.id,persistence.acceptanceFiles(runId,e.timestamp)])), artifacts:[],
    };
  }
  const taskReadModel = task => { const { teamId, team, priority, ...record } = task; return clone({ ...record, memberAgentIds: task.memberAgentIds || [...(task.memberSnapshots || []).map(member => member.id), task.managerSnapshot?.id || task.managerAgentId].filter(Boolean) }); };
  function taskDeletionBlock(taskId) {
    const relatedRuns = journal.select("runs", "taskId", taskId);
    if (relatedRuns.some((run) => ["planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused"].includes(run.status) || journal.select("traces", "runId", run.id).some(trace => trace.status === "running"))) return "active_run";
    const runIds = new Set(relatedRuns.map((run) => run.id));
    return [...runIds].some(runId => journal.select("dispatches", "runId", runId).some(item => item.interactionOnly && !["done", "cancelled"].includes(item.status))) ? "active_inquiries" : null;
  }
  let communicationNotificationCache, catalogCache;
  const context = {
    ...catalog,
    addEvent,
    assertNode,
    beginWait,
    currentRunAgent,
    dispatchView,
    followedRuntime,
    getRole,
    getRun,
    getTask,
    getTeam,
    getTrace,
    journal,
    notify,
    persistence,
    runAgent,
    runAutoRetry,
    runtimeConnectionKey,
    runtimeInstalled,
    save,
    sessionHandover,
    state,
    taskDeletionBlock,
    taskReadModel,
    taskRuns,
    workspaceRoot,
    workspaceRootAuthoritative
  };
  // Preserve the order of Store methods whose domains interleave at the public entry point.
  const { deleteAgent, ...employeeWrites } = employeeCommands(context);
  const { nextProviderRetryAt, listDispatches, enqueueManagerAssignments, ...dispatchQueue } = dispatchCommands(context);
  const { buildTask, ...taskLifecycle } = taskCommands(context);
  const { workspaceRetry, cancelRun, ...runLifecycle } = runCommands(context);
  return {
    ...communicationCommands(state, save, withRoleSnapshot, journal, persistence, notify),
    ...automationCommands(state, journal, persistence),
    ...historyCommands(state, { databasePath, employeeConfiguration, journal, persistence }),
    configurationBlocked(){return persistence.configurationBlocked();},
    close() { this.closeHistory(); listeners.clear(); notificationListeners.clear(); pendingNotifications.length=0; persistence.close(); },
    // Both handles belong to this instance. The idle HTTP lease spans the two VACUUMs.
    compactStorageDatabases() {
      if (transactionDepth) throw Error('数据库事务尚未结束，请稍后清理');
      const databases = [{id:'database',...persistence.compactDatabase()},{id:'history',...this.compactHistoryDatabase()}];
      const net = databases.reduce((sum,item) => sum + item.beforeBytes - item.bytes,0);
      return {target:'database',freedBytes:Math.max(0,net),details:{databases}};
    },
    // Check persisted active work even if no provider process is currently registered.
    storageCleanupBlock() {
      if (journal.select('dispatches','status','claimed',{idsOnly:true}).length) return '任务投递正在执行，请稍后清理';
      if (['claimed','running'].some(status => journal.select('communicationDeliveries','status',status,{idsOnly:true}).length)) return '沟通成员正在回复，请稍后清理';
      for (const status of ['planning','running','review']) {
        if (journal.select('runs','status',status).some(run => getTask(run.taskId)?.kind === 'automation')) return '自动化正在执行，请稍后清理';
      }
      return null;
    },
    // Commit logical removal before touching files so interrupted cleanup is retryable.
    markStorageContentPurged(ids) {
      const at = now();
      return this.transaction(() => {
        for (const id of ids) {
          const row = journal.get('artifacts',id);
          if (row && !row.contentPurgedAt) { row.contentPurgedAt = at; row.contentPurgeReason = 'hidden-artifacts'; }
        }
      });
    },
    prepareDataReset() {
      if (state.runs.some(run => ["planning", "running", "review"].includes(run.status)) || state.traces.some(trace => trace.status === "running") || state.dispatches.some(delivery => delivery.status === "claimed") || state.communicationDeliveries.some(delivery => ["claimed", "running"].includes(delivery.status))) throw new Error("请先停止正在执行的任务和沟通，再清除数据");
      return state.runs.filter(run => getTask(run.taskId)?.workspaceManaged).map(run => ({ taskId: run.taskId, runId: run.id, path: resolve(run.workspacePath) }));
    },
    // Read only live candidate runs; notification progress lives outside the business database.
    async *attentionWaits() {
      let scanned = 0;
      for (const status of ['awaiting_human', 'awaiting_acceptance', 'failed']) {
        for (const runId of journal.select('runs', 'status', status, {idsOnly:true})) {
          if (++scanned % 32 === 0) await new Promise(resolve=>setImmediate(resolve));
          const run = getRun(runId);
          if (run?.status !== status) continue;
          const task = getTask(run.taskId);
          if (!task || task.archivedAt || ![status, ...(status === 'failed' ? ['blocked'] : [])].includes(task.status)) continue;
          let since = run.acceptanceRequest?.requestedAt || task.updatedAt;
          if (status === 'failed') since = run.completedAt || task.updatedAt;
          if (status === 'awaiting_human') {
            const question = journal.select('dispatches','runId',runId).filter(d=>d.status === 'waiting')
              .map(d=>journal.get('messages',d.waitingMessageId)).find(m=>m?.recipient.type === 'human');
            if (!question) continue;
            since = question.createdAt > task.updatedAt ? question.createdAt : task.updatedAt;
          }
          if (status === 'awaiting_acceptance' && task.automationId && this.canCompleteRun(run.id)) {
            const automation = journal.get('automations', task.automationId);
            if (automation?.enabled && automation.nextTriggerAt) continue;
            if (automation?.updatedAt > since) since = automation.updatedAt;
          }
          yield {runId, taskId:task.id, title:task.title, status, since:Date.parse(since)};
        }
      }
    },
    // A stable installation identifier scopes navigation independently of the access path.
    getInstallationId() { return state.settings.installationId; },
    getNavigationNotifications() {
      const communicationVersion = ['communicationConversations', 'communicationMessages', 'communicationDeliveries', 'agents']
        .map(name => journal.version(name)).join(':');
      if (communicationNotificationCache?.version !== communicationVersion) {
        communicationNotificationCache = { version: communicationVersion, unreadCount: this.communicationUnreadCount() };
      }
      return {
        taskAttentionCount: persistence.countTasksByStatus(TASK_ATTENTION_STATUSES),
        communicationUnreadCount: communicationNotificationCache.unreadCount
      };
    },
    getCatalogReferences() {
      const version=['agents','roles','teams','workflowTemplates','tasks'].map(name=>journal.version(name)).join(':');if(catalogCache?.version===version)return clone(catalogCache.value);
      const value={
        agents:state.agents.filter(item=>item.status!=='deleted').map(({id,name,kind,status,description,color,initials,roleIds})=>({id,name,kind,status,description:description?.slice(0,240),color,initials,roleIds:clone(roleIds)})),
        roles:state.roles.map(({id,name})=>({id,name})),
        teams:state.teams.map(item=>({id:item.id,name:item.name,status:item.status,memberAgentIds:teamMembers(item)})),
        workflowTemplates:state.workflowTemplates.map(({id,name})=>({id,name})),
        taskWorkflows:persistence.taskWorkflowReferences()
      };catalogCache={version,value};return clone(value);
    },
    getOverview() {
      const statuses=['awaiting_human','awaiting_acceptance','paused','blocked','failed','planning','running','review'];
      const runs=statuses.flatMap(status=>journal.select('runs','status',status).filter(run=>getTask(run.taskId)?.kind!=='automation').slice(0,1)).map(run=>this.getRunSummary(run.id).run);
      const tasks=this.queryDirectory('tasks',{page:1,pageSize:3}).items;
      const logs=this.getExecutionLogs({source:'task',limit:6}).items.reverse(),events=logs.map(row=>({id:row.id,timestamp:row.timestamp,type:row.type,message:row.message,actor:{name:row.name},data:{}}));
      return {overviewCounts:persistence.overviewCounts(),runs,tasks,events,teams:state.teams.length?[this.getDirectoryItem('teams',state.teams[0].id)]:[]};
    },
    getDirectoryItem(name,id) {
      const item=journal.get(name,id);if(!item || name==='agents' && item.status==='deleted')throw new Error('目录记录不存在');
      if(name==='agents')return employeeConfiguration(item);
      if(name==='roles')return roleView(item);
      if(name==='tasks')return {...taskReadModel(item),runs:taskRuns(id).map(({id,taskId,status})=>({id,taskId,status}))};
      if(name==='teams')return clone({...item,memberAgentIds:teamMembers(item),members:teamMembers(item).map(id=>employeeConfiguration(getAgent(id)))});
      return clone(item);
    },
    queryDirectory(name,query={}) {
      const page=persistence.queryEntities(name,query);
      page.items=page.items.map(id=>{
        if(name==='tasks') {
          const task=getTask(id), runs=taskRuns(id);
          return {
            id, title:task.title, objective:task.objective.slice(0,240), status:task.status, autoRetry:runAutoRetry(runs[0]),
            workspaceKind:task.workspaceManaged?'managed':'legacy', memberAgentIds:task.memberAgentIds, workflowTemplateId:task.workflowTemplateId, workflowSnapshot:{name:task.workflowSnapshot.name},
            pinnedAt:task.pinnedAt || null, archivedAt:task.archivedAt, createdAt:task.createdAt, updatedAt:task.updatedAt, deletionBlockedBy:taskDeletionBlock(id),
            runs:runs.map(({id,taskId,status})=>({id,taskId,status}))
          };
        }
        const item=this.getDirectoryItem(name,id);
        if(name==='workflowTemplates')item.referenceCount=journal.select('tasks','workflowTemplateId',id).length;
        return item;
      });
      return page;
    },
    getBootstrap({light=false}={}) {
      if(light)return {installationId:state.settings.installationId,...this.getNavigationNotifications()};
      const tasks = state.tasks.filter(task => task.kind !== "automation").map((task) => ({ id: task.id, title: task.title, objective: task.objective.slice(0, 240), status: task.status, workspaceKind: task.workspaceManaged ? "managed" : "legacy", memberAgentIds: task.memberAgentIds || [...(task.memberSnapshots || []).map(member => member.id), task.managerSnapshot?.id || task.managerAgentId].filter(Boolean), workflowTemplateId: task.workflowTemplateId, workflowSnapshot: { name: task.workflowSnapshot.name }, archivedAt: task.archivedAt, deletionBlockedBy: taskDeletionBlock(task.id), createdAt: task.createdAt, updatedAt: task.updatedAt }));
      const taskById = new Map(tasks.map((task) => [task.id, task]));
      const counts = new Map(state.runs.map((run) => [run.id, { traceCount: 0, ...persistence.artifactCounts(run.id) }]));
      for (const trace of state.traces) if (counts.has(trace.runId)) counts.get(trace.runId).traceCount++;
      return { installationId: state.settings.installationId, communicationUnreadCount: this.listCommunications().reduce((sum, item) => sum + item.unreadCount, 0), tasks: clone(tasks), runs: state.runs.filter(run => taskById.has(run.taskId)).map((run) => ({ id: run.id, taskId: run.taskId, status: run.status, startedAt: run.startedAt, completedAt: run.completedAt, task: clone(taskById.get(run.taskId)), ...counts.get(run.id) })), agents: this.listAgents(), roles: this.listRoles(), teams: this.listTeams(), workflowTemplates: this.listWorkflowTemplates(), events: state.events.filter(event => !event.type.startsWith("automation.") && (!event.runId || taskById.has(getRun(event.runId)?.taskId))).slice(-6).map((event) => ({ id: event.id, type: event.type, runId: event.runId, actor: clone(event.actor), timestamp: event.timestamp, message: event.message.slice(0, 240), data: {} })) };
    },
    getConsoleContentReference(runId, eventId) {
      const row = journal.get("events", eventId), event = row?.runId === runId && row.type === "runtime.event" && row.data?.auditVersion === 2 ? row : null;
      const trace = event && getTrace(event.data.traceId);
      const reference = event?.data?.contentRef;
      if (!getRun(runId) || !trace || trace.runId !== runId || trace.agentId !== event.actor?.id || !reference) throw new Error("执行内容不存在或当时未保存");
      const prefix = `runs/${runId}/traces/${trace.id}/`;
      if (!reference.storagePath?.startsWith(prefix) || !/^content-[0-9a-f-]{36}\.json$/.test(reference.storagePath.slice(prefix.length)) || !/^[0-9a-f]{64}$/.test(reference.sha256) || !Number.isInteger(reference.bytes) || reference.bytes < 1 || reference.bytes > 300000) throw new Error("执行内容关联无效");
      return clone(reference);
    },
    getConsoleEvents(runId, { agentId, traceId = null, before = null, limit = 200 } = {}) {
      const current = getRun(runId);
      if (!current || !current.participants.some(member => member.type === "agent" && member.id === agentId)) throw new Error("Run 成员不存在");
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("日志页大小必须在 1 至 500 之间");
      const trace = traceId ? getTrace(traceId) : null;
      if (traceId && (!trace || trace.runId !== runId || trace.agentId !== agentId)) throw new Error("Trace 不属于当前成员");
      const result=persistence.consolePage(runId,agentId,{traceId,before,limit});
      return {...result,events:result.events.map(consoleAuditProjection),traces:[...new Set([...result.events.map(event=>event.data?.traceId),traceId].filter(Boolean))].map(id=>getTrace(id)).filter(Boolean).map(trace=>clone(trace.runtime ? {...trace,agent:{id:trace.agentId,runtime:trace.runtime}} : trace))};

    },
    transaction(command) {
      if (transactionDepth) return command();
      journal.begin(); transactionDepth = 1;
      let result;
      try { result = command(); if (result?.then) throw new Error("Store 事务必须同步"); persistence.save(state, journal); journal.commit(); }
      catch (error) { if(error.committed)journal.commit();else journal.rollback(); pendingEvents.length = 0; pendingNotifications.length=0; waitStarts.clear(); throw error; }
      finally { transactionDepth = 0; }
      const starts = [...waitStarts.values()]; waitStarts.clear(); starts.forEach(deliverWaitStart);
      const events = pendingEvents.splice(0); events.forEach((event) => listeners.forEach((listener) => { try { listener(clone(event)); } catch { /* A subscriber cannot roll back committed state. */ } }));
      pendingNotifications.splice(0).forEach(deliverNotification);
      return result;
    },
    ...settingsCommands(context),
    nextProviderRetryAt,
    listDispatches,
    enqueueManagerAssignments,
    ...memberSessionCommands(context),
    ...dispatchQueue,
    ...collaborationCommands(context),
    ...acceptanceCommands(context),
    ...taskDeletionCommands(context),
    getExecutionLogs(query={}) {
      const page=persistence.executionLogPage(query), sample={events:[],communicationEvents:[],runs:[],tasks:[],communicationConversations:[],communicationDeliveries:[]};
      const seen=new Map();
      const include=(name,id)=>{if(!id)return;let ids=seen.get(name);if(!ids)seen.set(name,ids=new Set());if(ids.has(id))return;ids.add(id);const row=journal.get(name,id);if(row)sample[name].push(row);return row;};
      for(const {collection,event} of page.rows){sample[collection].push(event);if(collection==='events'){const run=include('runs',event.runId)||getRun(event.runId);if(run)include('tasks',run.taskId);}else{include('communicationConversations',event.conversationId);include('communicationDeliveries',event.deliveryId);}}
      const result=executionLogs(sample,{...query,before:null});return {...result,hasMore:page.hasMore};
    },
    subscribeWorkspaceChanges(listener) {
      return journal.onCommit(changes => {
        const topics = new Set();
        for (const name of changes.keys()) {
          if (name === 'events') topics.add('console');
          else if (name === 'communicationEvents') topics.add('chat-console');
          else if (name.startsWith('communication')) topics.add('chats');
          else if (['tasks','runs','dispatches','traces','messages','decisions','artifacts'].includes(name)) topics.add('tasks');
          else if (['automations','automationTriggers'].includes(name)) topics.add('automations');
        }
        if (topics.size) listener(topics);
      });
    },
    snapshot: () => clone(state), subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, subscribeNotifications(listener) { notificationListeners.add(listener); return () => notificationListeners.delete(listener); }, addEvent,
    listAgents: () => state.agents.filter(item => item.status !== "deleted").map(employeeConfiguration), listTeams: () => clone(state.teams.map((item) => {
      const { managerAgentId, ...team } = item, memberAgentIds = teamMembers(item);
      return { ...team, memberAgentIds, members: memberAgentIds.map(value => ({ ...employeeConfiguration(getAgent(value)), type: "agent" })) };
    })), listTasks: () => state.tasks.filter(task => task.kind !== "automation").map(taskReadModel), listWorkflowTemplates: () => clone(state.workflowTemplates), timeline: (runId = null) => clone(runId ? journal.select("events", "runId", runId) : state.events),
    listRuns: () => clone(state.runs.map((item) => ({ ...item, task: taskReadModel(getTask(item.taskId)), traceCount: journal.select("traces", "runId", item.id).length, ...persistence.artifactCounts(item.id) }))),
    getRun(runId) { const item = getRun(runId); if (!item) throw new Error("Run 不存在"); return clone(item); }, getTask(taskId) { const item = getTask(taskId); if (!item) throw new Error("任务不存在"); return taskReadModel(item); }, getRunAgent(runId, agentId) { return clone(currentRunAgent(getRun(runId), agentId)); },
    getRunTask(runId) { const current = getRun(runId); if (!current) throw new Error("Run 不存在"); const task = getTask(current.taskId); return clone({ ...taskReadModel(task), memberAgentIds: current.participants.filter(item=>item.type==="agent" && !(current.removedParticipantIds || []).includes(item.id)).map(item=>item.id), taskWorkspacePath: task.workspacePath, workspacePath: current.workspacePath || task.workspacePath, deletionBlockedBy: taskDeletionBlock(task.id) }); },
    // Scheduling needs facts, not the UI's expanded history or employee configuration.
    hasRunTraces(runId) { return journal.select("traces", "runId", runId, {idsOnly:true}).length > 0; },
    getRunMessage(runId, messageId) { const item=journal.get('messages',messageId);return clone(item?.runId===runId?item:null); },
    latestRunMessageId(runId) { return journal.select('messages','runId',runId,{last:1})[0]?.id || null; },
    getPreviousArtifactVersion(runId, artifactId) {
      const current = this.getRunArtifact(runId, artifactId);
      if (!current || current.deleted || current.version < 2) return null;
      const previousId = persistence.artifactVersionId(runId, current.name, current.version - 1);
      return previousId ? this.getRunArtifact(runId, previousId) : null;
    },
    getRunArtifact(runId, artifactId) { const item=journal.get('artifacts',artifactId);return clone(item?.runId===runId?item:null); },
    getRunExecutionContext(runId) {
      if (!getRun(runId)) throw new Error("Run 不存在");
      return {
        traces: journal.select("traces", "runId", runId,{last:18}).map(({id,workflowNodeId,agentId,type,status,error}) => ({id,workflowNodeId,agentId,type,status,error})),
        dispatches: journal.select("dispatches", "runId", runId).filter(item => !['done','cancelled'].includes(item.status)).map(({id,recipientAgentId,workflowNodeId,purpose,status}) => ({id,recipientAgentId,workflowNodeId,purpose,status})),
        artifacts: persistence.visibleArtifactIds(runId).map(id=>journal.get("artifacts",id)).map(({name,deleted,sha256,bytes}) => ({name,deleted,sha256,bytes})),
        pendingQuestions: this.pendingQuestions(runId),
        decisions: journal.select("decisions", "runId", runId).map(item => clone(item))
      };
    },
    // Scope checks precede aggregation so an unknown ID never returns a misleading zero.
    getUsage(scope = {},query = {}) {
      if (scope.taskId && !getTask(scope.taskId)) throw Error('任务不存在');
      if (scope.runId && getRun(scope.runId)?.taskId !== scope.taskId) throw Error('Run 不属于当前任务');
      if (scope.agentId && !getAgent(scope.agentId)) throw Error('员工不存在');
      if (scope.automationId && !journal.get('automations',scope.automationId)) throw Error('自动化不存在');
      return usageReport(persistence,scope,query);
    },
    // Replace the last observed snapshot even when cancellation has already changed status.
    recordTraceUsage(traceId,usage,cumulative) {
      const trace = getTrace(traceId);
      if (!trace || trace.runtime?.provider !== usage.provider) throw Error('调用用量与 Trace 不匹配');
      trace.usage = {...clone(usage),scope:'invocation'};
      if (cumulative) {
        const session = getRun(trace.runId).memberSessions?.[trace.agentId];
        if (session?.lastTraceId === traceId && session.sessionId === trace.providerSessionId) session.usageBaseline = clone(cumulative);
      }
      save();
    },
    getRunSummary(runId) {
      const current=getRun(runId);if(!current)throw new Error('Run 不存在');
      const traceCounts=persistence.traceCounts(runId),latest=new Map();
      for(const member of current.participants.filter(item=>item.type==='agent')) {
        const id=persistence.findEntities('traces',{runId,agentId:member.id},{last:true,limit:1})[0];if(id)latest.set(member.id,getTrace(id));
      }
      const acceptanceId=current.acceptanceRequest?.traceId;if(acceptanceId&&!Array.from(latest.values()).some(t=>t.id===acceptanceId)){const trace=getTrace(acceptanceId);if(trace)latest.set(acceptanceId,trace);}
      const dispatches=['queued','claimed','waiting','failed'].flatMap(status=>journal.select('dispatches','status',status)).filter(item=>item.runId===runId);if(current.failure?.dispatchId&&!dispatches.some(item=>item.id===current.failure.dispatchId)){const item=journal.get('dispatches',current.failure.dispatchId);if(item)dispatches.push(item);}
      return clone({run:{...current,task:this.getRunTask(runId),traceCounts,traceCount:Object.values(traceCounts).reduce((n,value)=>n+value,0),...persistence.artifactCounts(runId)},
        providerRetryHistory:persistence.providerRetryHistory(runId).map(row=>({...row, recipientAgentId:journal.get("dispatches",row.dispatchId)?.recipientAgentId})),
        traces:[...latest.values()], dispatches:dispatches.map(dispatchView), pendingQuestions:this.pendingQuestions(runId),
        artifacts:[], messages:[], decisions:[], events:[], failureEvents:[], deletedAgentIds:state.agents.filter(item=>item.status==='deleted').map(item=>item.id)});
    },
    getRunCollaboration(runId,{before=null,limit=30,human=false}={}) {
      const current=getRun(runId);if(!current)throw new Error('Run 不存在');
      if(!Number.isInteger(limit)||limit<1||limit>100)throw new Error('协作分页大小必须在 1 至 100 之间');
      const page = persistence.collaborationPage(runId, {before,limit,human});
      return clone({...page,workspace:collaborationWorkspace(current, page.selected)});
    },
    getRunTimeline(runId, options = {}) {
      const run = getRun(runId);
      if (!run) throw new Error('Run 不存在');
      const query = timelineQuery(options);
      const {selected, ...pagination} = persistence.runTimelinePage(runId, query);
      const messageIds = selected.filter(row => row.collection === 'messages').map(row => row.id);
      const workspace = messageIds.length ? collaborationWorkspace(run, messageIds) : null;
      const events = persistence.runTimelineEvents(runId, selected.filter(row => row.collection === 'events').map(row => row.id));
      const get = (collection,id) => collection === 'events' ? events.get(id) : journal.get(collection,id);
      return {...pagination, items:timelineRows(selected, run, workspace, get)};
    },
    getRunArtifacts(runId,{before=null,limit=20}={}) {
      if(!getRun(runId))throw new Error('Run 不存在');if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('分页大小无效');
      const {ids,...page}=persistence.artifactPage(runId,before,limit);
      return {...page,items:ids.map(id=>clone(journal.get('artifacts',id))),nextBefore:ids.at(-1)||null};
    },
    getRunTrace(runId,traceId){const trace=getTrace(traceId);if(!trace||trace.runId!==runId)throw new Error('Trace 不属于当前 Run');return clone(trace);},
    getRunWorkspace(runId, { summary = false } = {}) { const current = getRun(runId); if (!current) throw new Error("Run 不存在"); const traces = journal.select("traces", "runId", runId).map((item) => ({ ...item, agent: { id: item.agentId, name: current.participants.find(member=>member.id===item.agentId)?.name, ...(item.runtime ? { runtime: item.runtime } : {}) } })); const artifacts = persistence.visibleArtifactIds(runId).map(id=>journal.get("artifacts",id)).map((item) => (summary ? { ...item } : { ...item, trace: getTrace(item.traceId), agent: { id: item.ownerAgentId, name: current.participants.find(member=>member.id===item.ownerAgentId)?.name } })); return clone({ deletedAgentIds: state.agents.filter(item => item.status === "deleted").map(item => item.id), failureEvents: journal.select("events", "runId", runId).filter(event => event.type === "trace.failed").slice(-20).map(consoleAuditProjection), pendingQuestions: this.pendingQuestions(runId), dispatches: this.listDispatches(runId), run: { ...current, participants: current.participants.map(member => member.type === "agent" ? currentRunAgent(current, member.id) || member : member), manager: currentRunAgent(current, current.manager.id) || current.manager, task: this.getRunTask(runId), ...persistence.artifactCounts(runId) }, traces, artifacts, messages: journal.select("messages", "runId", runId), decisions: journal.select("decisions", "runId", runId), events: journal.select("events", "runId", runId).filter(item => (!summary || ["dispatch.retry_scheduled", "dispatch.retry_requested", "dispatch.retry_stopped", "dispatch.escalated", "dispatch.coordination_followups_settled", "session.reset", "session.runtime_changed", "run.completed", "run.awaiting_acceptance", "run.acceptance_reopened", "run.recovered", "run.cancelled", "run.paused", "run.resumed", "run.inquiries_cancelled", "run.failed", "run.retry_requested", "run.orchestration_retry_requested", "run.reassessment_requested"].includes(item.type))) }); },
    ...workflowCommands(context),
    ...employeeWrites,
    ...extensionCommands(context),
    deleteAgent,
    ...roleCommands(context),
    ...teamCommands(context),
    buildTask,
    workspaceRequest(user, key, scope, input, command) {
      if(key===undefined)return {value:command(),replayed:false};
      if(typeof key!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(key))throw Error('无效的请求标识');
      const id='evt_workspace_'+createHash('sha256').update(user.id+'\n'+key).digest('hex');
      const fingerprint=createHash('sha256').update(JSON.stringify([scope,input])).digest('hex');
      const previous=journal.get('events',id);
      if(previous){
        if(previous.data.fingerprint!==fingerprint)throw Error('请求标识已用于另一项操作');
        return {value:clone(previous.data.receipt),replayed:true};
      }
      return this.transaction(()=>{
        const value=command();
        state.events.push({id,type:'workspace.command',runId:null,actor:{type:'human',id:user.id,name:user.name},
          timestamp:now(),message:scope,data:{fingerprint,receipt:clone(value)}});
        return {value,replayed:false};
      });
    },
    updateWorkspaceAccess(kind, id, access) {
      const collection = {task:'tasks',automation:'automations',chat:'communicationConversations'}[kind];
      const item = collection && journal.get(collection,id);
      if(!item) throw Error("资源不存在");
      item.access = clone(access);
      save();
    },
    workspaceAutomationAttention() {
      return state.tasks.filter(t=>t.automationId && !t.archivedAt && ['failed','paused','blocked','awaiting_human'].includes(t.status)).map(taskReadModel);
    },
    workspaceRetry,
    workspaceAutomations() { return state.automations.map(item=>this.getAutomation(item.id)); },
    ...taskLifecycle,
    ...runLifecycle,

    collaborationCandidates(runId) { const current = getRun(runId); return clone(getTask(current.taskId).workflowSnapshot.nodes); }, setCurrentFocus(runId, nodeId, reason = "项目经理已选择下一次协作") { const current = getRun(runId); assertNode(current, nodeId); current.currentFocus = { nodeId, reason: text(reason, "当前工作重心说明"), updatedAt: now() }; save(); return clone(current.currentFocus); },
    createTrace(runId, input = {}) { const current = getRun(runId); assertNode(current, input.workflowNodeId); if (!runAgent(current, input.agentId)) throw new Error("Trace Agent 不属于 Run"); const item = { id: id("trace"), inputMessageId: id("input"), runId, workflowNodeId: input.workflowNodeId, agentId: input.agentId, type: input.type || "node", status: "running", startedAt: now(), endedAt: null, tracePath: `runs/${runId}/traces/`, inputArtifactIds: [], outputArtifactIds: [], promptRef: null, error: null }; state.traces.push(item); save(); return clone(item); }, completeTrace(traceId, patch = {}) { const current = getTrace(traceId); if (!current) throw new Error("Trace 不存在"); current.status = patch.status || "completed"; current.endedAt = now(); current.tracePath = patch.tracePath || `runs/${current.runId}/traces/${current.id}/events.ndjson`; current.error = patch.error || null; save(); return clone(current); },
    attachTracePrompt(traceId, reference = {}) { const current = getTrace(traceId); if (!current) throw new Error("Trace 不存在"); if (current.promptRef || reference.storagePath !== `runs/${current.runId}/traces/${current.id}/prompt-snapshot.json` || !/^[0-9a-f]{64}$/.test(reference.sha256 || "") || !Number.isInteger(reference.bytes) || reference.bytes < 1 || reference.bytes > 300000) throw new Error("提示词快照关联无效"); current.promptRef = { storagePath: reference.storagePath, bytes: reference.bytes, sha256: reference.sha256 }; save(); return clone(current); },
    getTracePromptReference(runId, traceId) { const trace = getTrace(traceId); const reference = trace?.promptRef; if (!getRun(runId) || !trace || trace.runId !== runId || !reference) throw new Error("提示词快照不存在或当时未保存"); if (reference.storagePath !== `runs/${runId}/traces/${trace.id}/prompt-snapshot.json` || !/^[0-9a-f]{64}$/.test(reference.sha256 || "") || !Number.isInteger(reference.bytes) || reference.bytes < 1 || reference.bytes > 300000) throw new Error("提示词快照关联无效"); return clone(reference); },
    acceptNodeResult(runId, nodeId, traceId, output, inputs = []) {
      if (["defects", "resolvesDefectIds", "verifiedDefectIds"].some(key => Object.hasOwn(output, key))) throw new Error("已移除独立问题清单字段；请在 summary 中说明问题与处理结果，并通过 handoff 或 consultation 交接");
      const current = getRun(runId), currentTrace = getTrace(traceId);
      assertNode(current, nodeId);
      if (!currentTrace || currentTrace.runId !== runId || currentTrace.workflowNodeId !== nodeId || currentTrace.status !== "running") throw new Error("Trace 不属于当前节点或不可验收");
      for (const input of inputs) {
        const item = { id: id("artifact"), runId, taskId: current.taskId, traceId, ownerAgentId: currentTrace.agentId, name: input.name, category: input.name.startsWith("repos/") ? "code" : "document", mediaType: input.mediaType || "application/octet-stream", storagePath: input.storagePath, sourcePath: input.sourcePath || null, sha256: input.sha256, bytes: input.bytes, deleted: Boolean(input.deleted), version: journal.select("artifacts", "runId", runId).filter(artifact => artifact.name === input.name).length + 1, createdAt: now() };
        state.artifacts.push(item); currentTrace.outputArtifactIds.push(item.id);
      }
      for (const input of (Array.isArray(output.decisions) ? output.decisions : [])) if (input?.summary) state.decisions.push({ id: id("decision"), runId, traceId, summary: input.summary, impact: input.impact || "clarification", affectedNodeIds: input.affectedNodeIds || [], rationale: input.rationale || "", status: "confirmed", createdAt: now(), confirmedAt: now() });
      save();
      return clone(currentTrace);
    }, failNode(runId, nodeId, traceId, error) { const current = getRun(runId); assertNode(current, nodeId); this.completeTrace(traceId, { status: "failed", error }); save(); },
    ...messageCommands(context),

    cancelRun
  };
}
