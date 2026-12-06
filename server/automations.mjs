import { automations } from "../client/contracts/automations.mjs";
import { assertContract } from "./store/inputs.mjs";
import { copyState } from "./state-journal.mjs";
import { randomUUID } from 'node:crypto';
import { previewSchedule, localTimeZone } from './automation-schedule.mjs';

const clone = copyState;
const active = new Set(['planning', 'running', 'review', 'awaiting_human', 'paused']);
function automationTaskTitle(name, timestamp, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', numberingSystem: 'latn'
  }).formatToParts(new Date(timestamp)).map(({type, value}) => [type, value]));
  return `${name}#${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}
export function automationCommands(state, journal, persistence) {
  state.automations ||= []; state.automationTriggers ||= [];
  const get = id => { const item = journal.get("automations", id); if (!item) throw new Error('自动化不存在'); return item; };
  const recordView = item => {
    const run = journal.get("runs", item.runId);
    const {configuration, ...summary} = item;
    return { ...summary, taskTitle: journal.get("tasks", item.taskId)?.title || null, status: run?.status || item.outcome, completedAt: run?.completedAt || null, completion: run?.confirmedBy ? run.confirmedBy === 'automation' ? 'automatic' : 'manual' : null };
  };
  const view = item => {
    const latest=journal.changes.has('automationTriggers') ? journal.select('automationTriggers','automationId',item.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id))[0] : journal.get('automationTriggers',persistence.latestAutomationTrigger(item.id));
    return {...clone(item),latestTrigger:latest?recordView(latest):null};
  };
  return {
    assertAutomationRunAvailable(runId) {
      const run=state.runs.find(value=>value.id===runId),task=state.tasks.find(value=>value.id===run?.taskId);
      if (task?.kind !== 'automation') return;
      if (state.runs.some(value=>value.id!==runId && state.tasks.find(item=>item.id===value.taskId)?.automationId===task.automationId && (active.has(value.status) || journal.select("traces", "runId", value.id).some(trace => trace.status==='running')))) throw new Error('此自动化已有其他轮次执行中，请先结束该轮再重试');
    },
    getAutomation(id) {
      const result = view(get(id));
      const tick = result.latestTrigger?.runId ? result.latestTrigger : journal.get('automationTriggers', persistence.latestAutomationTrigger(id, true));
      const run = tick && journal.get('runs', tick.runId);
      return {...result, latestExecution: run ? {runId:run.id, taskId:run.taskId, startedAt:run.startedAt, status:run.status} : null};
    },
    listAutomations(query = {}) {
      assertContract(query, automations.list.query, "query");
      const page=persistence.automationPage(null,query);return {...page,items:page.items.map(id=>view(get(id)))};
    },
    listAutomationTriggers(id, query = {}) {
      get(id);
      assertContract(query, automations.triggers.query, "query");
      const page=persistence.automationPage(id,query);return {...page,items:page.items.map(id=>recordView(journal.get('automationTriggers',id)))};
    },
    saveAutomation(input, automationId = null, at = new Date(), access = null) {
      assertContract(input, automationId ? automations.update.body : automations.create.body);
      const previous = automationId ? get(automationId) : null;
      if (previous && Object.keys(input).length === 1 && input.enabled === false) return this.transaction(() => { previous.enabled=false; previous.nextTriggerAt=null; previous.updatedAt=at.toISOString(); previous.version++; this.addEvent({type:'automation.saved',message:'自动化已停用',data:{automationId}}); return view(previous); });
      const next = { ...(previous || {}), ...input };
      next.timeZone = localTimeZone();
      const times = previewSchedule(next.cron, next.timeZone, at);
      const task = this.buildTask({ title: next.title, objective: next.objective, memberAgentIds: next.memberAgentIds, managerAgentId: next.managerAgentId, teamIds: input.teamIds, workflowTemplateId: next.workflowTemplateId, acceptanceCriteria: next.acceptanceCriteria });
      return this.transaction(() => {
        const item = { ...(access ? {access:clone(access)} : {}), id: previous?.id || 'automation_' + randomUUID(), version: (previous?.version || 0) + 1, title: task.title, objective: task.objective, memberAgentIds: task.memberAgentIds, managerAgentId: task.managerAgentId, workflowTemplateId: task.workflowTemplateId, acceptanceCriteria: task.acceptanceCriteria, cron: next.cron.trim().replace(/\s+/g,' '), timeZone: next.timeZone, enabled: next.enabled ?? true, nextTriggerAt: null, createdAt: previous?.createdAt || at.toISOString(), updatedAt: at.toISOString() };
        item.nextTriggerAt = item.enabled ? times[0] : null;
        if (previous) Object.assign(previous, item); else state.automations.push(item);
        this.addEvent({ type: 'automation.saved', message: '自动化配置已保存', data: { automationId: item.id, version: item.version } });
        return view(item);
      });
    },
    automationDeletionPlan(id) {
      if(get(id).enabled)throw new Error('请先停用自动化再删除');
      const taskIds=journal.select("tasks","automationId",id).map(item=>item.id), selected=new Set(taskIds);
      return {id,taskIds,runIds:state.runs.filter(item=>selected.has(item.taskId)).map(item=>item.id)};
    },
    deleteAutomation(id) {
      const plan=this.automationDeletionPlan(id);
      return this.transaction(() => {
        this.deleteTasks(plan.taskIds,{automationId:id});
        state.automationTriggers=state.automationTriggers.filter(item=>item.automationId!==id);
        state.automations=state.automations.filter(item=>item.id!==id);
        state.events=state.events.filter(item=>item.data?.automationId!==id);
        this.addEvent({type:'automation.deleted',message:'已删除停用自动化及全部任务',data:{automationId:id,taskCount:plan.taskIds.length}});
        return plan;
      });
    },
    dueAutomations(at = new Date()) { return persistence.dueAutomations(at); },
    triggerAutomation(id, { plannedAt = null, at = new Date(), actor = null } = {}) {
      const item = get(id), source = plannedAt ? 'schedule' : 'manual';
      if (plannedAt) {
        const existing = journal.select("automationTriggers", "automationId", id).find(record => record.source === 'schedule' && record.plannedAt === plannedAt);
        if (existing) return recordView(existing);
        if (!item.enabled || item.nextTriggerAt !== plannedAt || Date.parse(plannedAt) > +at) throw new Error('计划触发已失效');
      }
      const record = { id: 'trigger_' + randomUUID(), automationId: id, version: item.version, configuration: clone(item), source, ...(actor ? {triggeredBy:actor.id} : {}), plannedAt: plannedAt || at.toISOString(), createdAt: at.toISOString(), outcome: 'started', taskId: null, runId: null, reason: null };
      const advance = () => { if (plannedAt) get(id).nextTriggerAt = previewSchedule(item.cron, item.timeZone, at, 1)[0]; };
      const busy = state.runs.some(run => journal.get("tasks", run.taskId)?.automationId === id && (active.has(run.status) || journal.select("traces", "runId", run.id).some(trace => trace.status === 'running') || (run.status === 'awaiting_acceptance' && !this.canCompleteRun(run.id))));
      if (busy || plannedAt && +at - Date.parse(plannedAt) >= 60000) {
        record.outcome = 'skipped'; record.reason = busy ? '上一轮仍在执行或暂停，本次已跳过' : '离线或休眠错过计划时间，本次不补跑';
        return this.transaction(() => { advance(); state.automationTriggers.push(record); this.addEvent({type:'automation.skipped',message:record.reason,data:{automationId:id,triggerId:record.id}}); return recordView(record); });
      }
      try {
        return this.transaction(() => {
          const task = this.createTask({ title: automationTaskTitle(item.title, record.plannedAt, item.timeZone), objective: item.objective, memberAgentIds: item.memberAgentIds, managerAgentId: item.managerAgentId, workflowTemplateId: item.workflowTemplateId, acceptanceCriteria: item.acceptanceCriteria }, item.access);
          Object.assign(journal.get("tasks", task.id), { kind: 'automation', automationId: id, automationTriggerId: record.id, automationVersion: item.version });
          const run = this.createRun(task.id); record.taskId = task.id; record.runId = run.id;
          for (const previous of state.runs.filter(value => value.id !== run.id && value.status === 'awaiting_acceptance' && journal.get("tasks", value.taskId)?.automationId === id)) {
            if (!this.canCompleteRun(previous.id)) throw new Error('上一轮仍有未结束执行');
            this.confirmAutomationCompletion(previous.id, record.id);
          }
          advance(); state.automationTriggers.push(record);
          this.addEvent({ type: 'automation.triggered', runId: run.id, message: '自动化已触发', data: { automationId: id, triggerId: record.id } });
          return recordView(record);
        });
      } catch (error) {
        // The failed transaction rolled back the new task and all confirmations.
        record.taskId = null; record.runId = null; record.outcome = 'failed'; record.reason = error.message;
        return this.transaction(() => { advance(); state.automationTriggers.push(record); this.addEvent({type:'automation.trigger_failed',message:'自动化启动失败',data:{automationId:id,triggerId:record.id}}); return recordView(record); });
      }
    }
  };
}
