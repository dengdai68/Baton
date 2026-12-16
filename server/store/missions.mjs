import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { clone, now } from './shared.mjs';
import { assertContract } from './inputs.mjs';
import { missions } from '../../client/contracts/missions.mjs';

function required(value, label, max = 16000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(label + '为空或过长');
  return value.trim();
}
const wakeStatuses = new Set(['completed', 'awaiting_acceptance', 'cancelled', 'failed']);
export function missionCommands(
  { state, journal, getTeam, currentEmployee, teamMembers, memberIds, employeeConfiguration, withRoleSnapshot, getRun, getTask },
) {
  state.missions ||= [];
  state.missionEvents ||= [];
  const get = (id) => {
    const m = journal.get('missions', id);
    if (!m) throw new Error('长期目标不存在');
    return m;
  };
  function event(m, kind, content, actorId = null, refs = {}) {
    m.updatedAt = now();
    state.missionEvents.push({ id: randomUUID(), missionId: m.id, at: m.updatedAt, kind, actorId, content, ...refs });
  }
  const roster = (m) =>
    m.memberAgentIds.map((id) => {
      const a = currentEmployee(id);
      return {
        id,
        description: a?.description?.slice(0, 300),
        provider: a?.runtime?.provider,
        name: a?.name || '已删除员工',
        available: a?.status === 'active',
        duty: m.duties.find((row) => row.agentId === id)?.duty || '',
      };
    });
  const tasks = (m) =>
    m.links.map((link) => {
      const run = getRun(link.runId), task = getTask(link.taskId);
      const running = run
        ? journal.select('traces', 'runId', run.id).filter((t) => t.status === 'running').map((t) =>
          t.agentId === run.manager?.id ? run.manager.sourceAgentId : t.agentId
        )
        : [];
      return {
        ...link,
        workspacePath: run?.workspacePath,
        report: run?.acceptanceRequest?.summary?.slice(0, 3000),
        title: task?.title || '已删除任务',
        status: run?.status || 'deleted',
        running,
      };
    });
  const summary = (m) => ({
    id: m.id,
    objective: m.objective,
    status: m.status,
    phase: m.lease ? 'running' : m.error ? 'failed' : m.pending ? 'queued' : 'waiting',
    actorId: m.lease?.actorId,
    coordinatorId: m.coordinatorId,
    updatedAt: m.updatedAt,
    nextAt: m.nextAt,
    error: m.error,
    summary: m.summary,
  });
  const events = (m) => journal.select('missionEvents', 'missionId', m.id);
  function checkMember(m, id) {
    if (!m.memberAgentIds.includes(id) || currentEmployee(id)?.status !== 'active') {
      throw new Error('分工中的员工不可用或不在本目标中');
    }
  }
  return {
    createMission(input) {
      assertContract(input, missions.create.body);
      const { teamIds = [], memberAgentIds = [] } = input;
      const root = this.getWorkspaceSettings().workspaceRoot;
      if (!root) throw new Error('需要先设置工作目录');
      const selected = memberIds(memberAgentIds, { active: true, empty: true });
      const fromTeams = teamIds.flatMap((id) => {
        const t = getTeam(id);
        if (t?.status !== 'active') throw new Error('团队不存在或已停用');
        return teamMembers(t).filter((key) => currentEmployee(key)?.status === 'active');
      });
      const ids = memberIds([...new Set([...selected, ...fromTeams])], { active: true });
      const id = 'mission_' + randomUUID();
      const record = {
        id,
        objective: required(input.objective, '目标'),
        teamIds,
        memberAgentIds: ids,
        workspacePath: join(root, 'missions', id),
        createdAt: now(),
        updatedAt: now(),
        status: 'active',
        pending: true,
        lease: null,
        coordinatorId: null,
        duties: [],
        links: [],
        nextAt: null,
        error: null,
        summary: '',
        failedAgents: [],
      };
      return this.transaction(() => {
        state.missions.push(record);
        event(get(id), 'user', record.objective);
        return this.getMission(id);
      });
    },
    listMissions({ page = 1, pageSize = 30, search = '', agentId } = {}) {
      const items = (agentId ? this.missionForEmployee(agentId) : state.missions.slice()).filter((m) =>
        m.objective.toLowerCase().includes(search.toLowerCase())
      ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return {
        missions: items.slice((page - 1) * pageSize, page * pageSize).map((m) => agentId ? m : summary(m)),
        totalPages: Math.ceil(items.length / pageSize),
        total: items.length,
        page,
        pageSize,
        hasMore: page * pageSize < items.length,
      };
    },
    getMission(id) {
      const m = get(id);
      return clone({
        ...summary(m),
        workspacePath: m.workspacePath,
        members: roster(m),
        tasks: tasks(m),
        events: events(m).slice(-150),
      });
    },
    missionForEmployee(id) {
      return state.missions.filter((m) => m.memberAgentIds.includes(id) && m.status !== 'ended').map((m) => ({
        ...summary(m),
        duty: roster(m).find((a) => a.id === id).duty,
        tasks: tasks(m).filter((t) => t.running.includes(id)),
      }));
    },
    updateMission(id, input, documentPath) {
      if (input.document) throw new Error('请通过文件服务保存资料');
      assertContract(input, missions.update.body);
      const m = get(id), { action, content } = input;
      if (m.status === 'ended') throw new Error('目标已结束');
      if (action !== 'message' && content !== undefined) throw new Error('仅补充指令可以指定内容');
      if (action === 'resume' && m.status !== 'paused' || !['end', 'resume'].includes(action) && m.status !== 'active') {
        throw new Error('当前状态无法执行此操作');
      }
      return this.transaction(() => {
        m.lease = null;
        m.error = null;
        m.failedAgents = [];
        m.status = action === 'end' ? 'ended' : action === 'pause' ? 'paused' : 'active';
        m.pending = m.status === 'active';
        m.nextAt = null;
        event(
          m,
          action === 'message' ? 'user' : 'control',
          action === 'message'
            ? required(content, '指令')
            : ({ resume: '继续目标', wake: '立即跟进', pause: '暂停目标', end: '结束目标' })[action],
          null,
          documentPath ? { documentPath } : {},
        );
        return this.getMission(id);
      });
    },
    dueMissions(at = Date.now()) {
      const due = [];
      for (const m of state.missions) {
        if (m.status !== 'active') continue;
        if (m.lease && Date.parse(m.lease.until) > at) continue;
        // Record non-terminal transitions too, so a second submission after rework wakes us again.
        const changed = m.links.filter(link => (getRun(link.runId)?.status || 'deleted') !== link.observed);
        const scheduled = m.nextAt && Date.parse(m.nextAt) <= at;
        if (m.lease || changed.length || scheduled) {
          this.transaction(() => {
            let wake = Boolean(m.lease || scheduled);
            if (m.lease) {
              event(m, 'system', '上次执行中断，重新领取');
              m.lease = null;
            }
            for (const link of changed) {
              link.observed = getRun(link.runId)?.status || 'deleted';
              if (!wakeStatuses.has(link.observed)) continue;
              wake = true;
              event(m, 'task', '任务状态更新 · ' + link.observed, null, { taskId: link.taskId, runId: link.runId });
            }
            if (scheduled) {
              event(m, 'system', '已到约定时间');
              m.nextAt = null;
            }
            if (wake) {
              m.error = null;
              m.failedAgents = [];
              m.pending = true;
            }
          });
        }
        if (m.pending) due.push(m.id);
      }
      return due;
    },
    recoverMissions() {
      for (const m of state.missions) {
        if (m.lease) {
          this.transaction(() => {
            m.lease = null;
            m.pending = m.status === 'active';
            event(m, 'system', '后台重启，已恢复未完成的决策');
          });
        }
      }
    },
    claimMission(id) {
      const m = get(id);
      if (!m.pending || m.lease || m.status !== 'active') return;
      const available = roster(m).filter((a) => a.available && !m.failedAgents.includes(a.id));
      const actor = available.find((a) => a.id === m.coordinatorId) || available[0];
      return this.transaction(() => {
        m.pending = false;
        if (!actor) {
          m.error = '当前没有可用员工';
          event(m, 'error', m.error);
          return;
        }
        const lease = {
          token: 'decision_' + randomUUID(),
          actorId: actor.id,
          until: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
        m.lease = lease;
        event(m, 'start', m.coordinatorId ? '开始跟进' : '首次分析分工', actor.id, { decisionId: lease.token });
        return { ...this.getMission(id), token: lease.token };
      });
    },
    missionAgent(id, token) {
      const m = get(id);
      if (m.lease?.token !== token) throw new Error('决策已失效');
      checkMember(m, m.lease.actorId);
      return withRoleSnapshot(employeeConfiguration(currentEmployee(m.lease.actorId)));
    },
    missionCurrent(id, token) {
      return get(id).lease?.token === token;
    },
    failMission(id, token, reason) {
      const m = get(id);
      if (m.lease?.token !== token) return;
      this.transaction(() => {
        const actor = m.lease.actorId;
        m.lease = null;
        m.failedAgents.push(actor);
        m.pending = !m.coordinatorId && roster(m).some((a) => a.available && !m.failedAgents.includes(a.id));
        m.error = m.pending ? null : reason;
        if (!m.pending) m.nextAt = null;
        event(m, 'error', reason, actor, { decisionId: token });
      });
    },
    finishMission(id, token, result) {
      const m = get(id);
      if (m.lease?.token !== token) return [];
      const actor = m.lease.actorId;
      checkMember(m, actor);
      checkMember(m, result.coordinatorId);
      if (result.tasks.length > 3) throw new Error('每轮最多新建 3 项任务');
      const duties = result.duties.map(({ agentId, duty }) => {
        checkMember(m, agentId);
        return { agentId, duty: required(duty, '职责', 500) };
      });
      if (new Set(duties.map((a) => a.agentId)).size !== duties.length) throw new Error('重复分工');
      const next = result.nextAt ? Date.parse(result.nextAt) : null;
      if (next !== null && (!Number.isFinite(next) || next < Date.now() + 60000)) throw new Error('下一次检查时间无效');
      return this.transaction(() => {
        const runs = [];
        const handover = !m.coordinatorId && actor !== result.coordinatorId;
        m.coordinatorId = result.coordinatorId;
        m.summary = required(result.summary, '决策摘要');
        m.duties = duties;
        m.failedAgents = [];
        m.nextAt = next ? new Date(next).toISOString() : null;
        event(m, 'decision', m.summary, actor, { decisionId: token, duties, coordinatorId: m.coordinatorId, nextAt: m.nextAt });
        for (const req of result.tasks) {
          const key = required(req.key, '任务键', 160);
          if (m.links.some((link) => link.key === key)) continue;
          const ids = [...new Set([req.managerAgentId, ...req.memberAgentIds])];
          ids.forEach((a) => checkMember(m, a));
          const task = this.createTask({
            title: required(req.title, '标题', 200),
            objective: required(req.objective, '任务要求'),
            managerAgentId: req.managerAgentId,
            memberAgentIds: ids,
            workflowTemplateId: req.workflowTemplateId || null,
          });
          Object.assign(getTask(task.id), { missionId: id, missionPath: m.workspacePath, missionObjective: m.objective });
          const run = this.createRun(task.id);
          const link = { key, taskId: task.id, runId: run.id, managerAgentId: req.managerAgentId, observed: run.status };
          m.links.push(link);
          runs.push(run.id);
          event(m, 'task', '创建任务 · ' + task.title, actor, { ...link, decisionId: token });
        }
        m.lease = null;
        m.pending = handover && !runs.length && !m.nextAt;
        return runs;
      });
    },
  };
}
