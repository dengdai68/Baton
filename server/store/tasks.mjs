import { tasks } from "../../client/contracts/tasks.mjs";
import { assertContract, assertWorkflowBranches, runtime } from "./inputs.mjs";
import { clone, humanMember, now, text } from "./shared.mjs";
import { randomInt, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const projectColors = ['blue', 'violet', 'green', 'orange', 'red', 'gray'];

// Record delivery reviews and resolve acceptance requests.
export function acceptanceCommands({ addEvent, beginWait, getRun, getTask, journal, notify, save }) {
  return {
    confirmAutomationCompletion(runId, triggerId) {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (
        !current || task.kind !== "automation" || current.status !== "awaiting_acceptance" ||
        !this.canCompleteRun(runId)
      ) throw new Error("自动确认只能用于已结束执行的自动化待验收记录");
      current.status = "completed";
      current.completedAt = now();
      current.confirmedAt = current.completedAt;
      current.confirmedBy = "automation";
      current.confirmedByTriggerId = triggerId;
      current.summary = "下一轮执行前已自动确认完成。";
      task.status = "done";
      task.updatedAt = now();
      addEvent({
        type: "run.completed",
        runId,
        message: current.summary,
        data: { confirmedAt: current.confirmedAt, triggerId, completion: "automatic" },
      });
      save();
      return clone(current);
    },

    confirmRunCompletion(runId, actor = humanMember) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || task.archivedAt || current.status !== "awaiting_acceptance") {
          throw new Error("请在人类验收阶段确认完成");
        }
        this.settleCoordinationFollowups(runId);
        current.status = "completed";
        current.completedAt = now();
        current.confirmedAt = current.completedAt;
        current.confirmedBy = actor.id;
        current.summary = "人类已验收并确认任务完成。";
        task.status = "done";
        task.updatedAt = now();
        addEvent({
          type: "run.completed",
          runId,
          actor,
          message: "人类已验收并确认任务完成。",
          data: { confirmedAt: current.confirmedAt },
        });
        save();
        return clone(current);
      });
    },

    recordDeliveryReview(runId, traceId, input) {
      const current = getRun(runId);
      current.deliveryReview = { ...clone(input), traceId };
      save();
      return clone(current.deliveryReview);
    },
    // Platform-created coordination follow-ups (deferred-decision revisits,
    // format corrections, delivery notices) exist only to continue coordination.
    // A concluded Run makes them unclaimable forever, so the terminal decision
    // legitimately cancels them with an audit record — never silently.
    settleCoordinationFollowups(runId) {
      const pending = journal.select("dispatches", "runId", runId).filter((item) =>
        item.coordinationFollowup && !["done", "cancelled"].includes(item.status)
      );
      if (!pending.length) return [];
      for (const item of pending) {
        item.status = "cancelled";
        item.nextRetryAt = null;
        item.updatedAt = now();
      }
      addEvent({
        type: "dispatch.coordination_followups_settled",
        runId,
        message: "终止安排或人类确认已取代未执行的平台协调复核投递；这些投递已取消并保留记录。",
        data: { dispatchIds: pending.map((item) => item.id) },
      });
      save();
      return pending.map((item) => item.id);
    },

    requestHumanAcceptance(runId, { traceId = null, summary = "项目经理已提交人类验收。" } = {}) {
      const current = getRun(runId), task = getTask(current.taskId);
      if (
        current.status === "failed" ||
        journal.select("traces", "runId", runId).some((item) => item.status === "running") ||
        journal.select("dispatches", "runId", runId).some((item) =>
          !["done", "cancelled"].includes(item.status) && !item.deferredRevisit
        )
      ) throw Object.assign(new Error("仍有成员执行、排队或等待答复，不能提交验收"), { code: "COORDINATION_PENDING" });
      if (task.kind === "automation" && summary === "项目经理已提交人类验收。") summary = "项目经理已完成本轮交付。";
      this.settleCoordinationFollowups(runId);
      const entering = current.status !== "awaiting_acceptance";
      current.acceptanceRequest = { traceId, summary, requestedAt: now(), managerAgentId: current.manager.id };
      current.status = "awaiting_acceptance";
      current.summary = summary;
      task.status = "awaiting_acceptance";
      task.updatedAt = now();
      const event = addEvent({
        type: "run.awaiting_acceptance",
        runId,
        actor: { type: "agent", id: current.manager.id, name: current.manager.name },
        message: summary,
        data: { acceptanceRequest: clone(current.acceptanceRequest) },
      });
      save();
      if (entering) {
        beginWait(runId, current.status, current.acceptanceRequest.requestedAt);
        notify({ id: event.id, type: event.type, runId, taskId: task.id, title: task.title });
      }
      return clone(current);
    },

    canCompleteRun(runId) {
      return !journal.select("traces", "runId", runId).some((item) => item.status === "running") &&
        !journal.select("dispatches", "runId", runId).some((item) => !["done", "cancelled"].includes(item.status));
    },
  };
}

// Check and perform task deletion in a Store transaction.
export function taskDeletionCommands({ getTask, journal, save, state, taskDeletionBlock, taskReadModel }) {
  // Describe the reason task deletion is blocked.
  function taskDeletionError(blockedBy) {
    return blockedBy === "active_inquiries"
      ? "存在未结束答疑，不能删除 Task；请先停止答疑或等待答复完成"
      : "存在活跃或暂停的 Run，不能删除 Task";
  }
  return {
    assertTaskDeletionAllowed(taskId, { automationId } = {}) {
      const task = getTask(taskId);
      if (!task) throw new Error("Task 不存在");
      if (task.kind === "automation" && task.automationId !== automationId) {
        throw new Error("自动化任务请从已停用的自动化中统一删除");
      }
      const blockedBy = taskDeletionBlock(taskId);
      if (blockedBy) throw new Error(taskDeletionError(blockedBy));
      return taskReadModel(task);
    },

    deleteTasks(taskIds, options) {
      const selected = new Set(taskIds),
        tasks = taskIds.map((taskId) => this.assertTaskDeletionAllowed(taskId, options));
      const runIds = new Set(
        taskIds.flatMap((taskId) => journal.select("runs", "taskId", taskId).map((run) => run.id)),
      );
      state.tasks = state.tasks.filter((item) => !selected.has(item.id));
      state.runs = state.runs.filter((item) => !runIds.has(item.id));
      for (const name of ["traces", "artifacts", "messages", "runAttachments", "dispatches", "decisions", "events"]) {
        state[name] = state[name].filter((item) => !runIds.has(item.runId));
      }
      save();
      return { tasks, runIds: [...runIds] };
    },

    deleteTask(taskId, options) {
      const result = this.deleteTasks([taskId], options);
      return { task: result.tasks[0], runIds: result.runIds };
    },
  };
}

// Build task snapshots and maintain editable drafts and archive state.
export function taskCommands(
  {
    addEvent,
    currentEmployee,
    employeeConfiguration,
    getAgent,
    getTask,
    getTeam,
    journal,
    memberIds,
    save,
    state,
    taskReadModel,
    taskRuns,
    teamMembers,
    withRoleSnapshot,
  },
) {
  function resolveProject(id, currentId) {
    if (id === null) return null;
    const project = journal.get("projects", id);
    if (!project) throw new Error("项目不存在");
    if (project.archivedAt && id !== currentId) throw new Error("项目已归档，请先恢复项目");
    return id;
  }

  function projectName(value, except) {
    const name = text(value, "项目名称");
    if (state.projects.some(p => p.id !== except && p.name.toLowerCase() === name.toLowerCase()))
      throw new Error("已有同名项目，请使用其他名称");
    return name;
  }

  // Validate node ownership against the selected team and repository bindings.
  function assignments(currentMembers, template, input = {}) {
    const result = {};
    for (const item of template.nodes) {
      const agentId = input[item.id] || (item.reuseOwnerFrom && result[item.reuseOwnerFrom]);
      if (!agentId || !currentMembers.memberAgentIds.includes(agentId) || getAgent(agentId)?.status !== "active") {
        throw new Error(`节点「${item.title}」必须显式分配给一位可用任务成员`);
      }
      result[item.id] = agentId;
    }
    const repositories = new Map();
    for (const item of template.nodes.filter((node) => node.repositoryPath)) {
      const owner = result[item.id];
      if (repositories.has(owner) && repositories.get(owner) !== item.repositoryPath) {
        throw new Error("一个成员只能处理一个 Git 仓库");
      }
      repositories.set(owner, item.repositoryPath);
    }
    return result;
  }
  return {
    listProjects() {
      const totals = new Map();
      for (const task of state.tasks) {
        if (task.kind === "automation" || task.archivedAt) continue;
        const id = task.projectId || null;
        totals.set(id, (totals.get(id) || 0) + 1);
      }
      return { projects: state.projects.map(p => ({ ...p, count: totals.get(p.id) || 0 })),
        unassigned: totals.get(null) || 0 };
    },

    createProject(input) {
      assertContract(input, tasks["create-project"].body);
      return this.transaction(() => {
        const project = { id: "project_" + randomUUID(), name: projectName(input.name), color: projectColors[randomInt(projectColors.length)], archivedAt: null };
        state.projects.push(project);
        return clone(project);
      });
    },

    updateProject(id, input) {
      assertContract(input, tasks["update-project"].body);
      return this.transaction(() => {
        const project = journal.get("projects", id);
        if (!project) throw new Error("项目不存在");
        if (input.name !== undefined) project.name = projectName(input.name, id);
        if (input.archived !== undefined) project.archivedAt = input.archived ? project.archivedAt || now() : null;
        return clone(project);
      });
    },

    moveTasks(input) {
      assertContract(input, tasks.move.body);
      return this.transaction(() => {
        const changes = input.taskIds.map(id => {
          const task = getTask(id);
          if (!task || task.kind === "automation" || task.archivedAt) throw new Error("请选择未归档的普通任务");
          return { id, previous: task.projectId ?? null, projectId: resolveProject(input.projectId, task.projectId) };
        });
        for (const change of changes) getTask(change.id).projectId = change.projectId;
        return changes;
      });
    },

    // Uploads are unbound until the entire draft transaction succeeds.
    bindTaskAttachments(task, ids, previous) {
      if (ids === undefined) return;
      if (!Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length) throw new Error("每条消息最多 10 个不重复的附件");
      const retained = new Map((previous?.attachments || []).map(file => [file.id, file]));
      const files = ids.map(id => {
        if (retained.has(id)) return retained.get(id);
        const file = journal.get('runAttachments', id);
        if (!file || file.runId !== null) throw new Error("附件不属于当前任务或不存在");
        return file;
      });
      task.attachments = clone(files);
      const claimed = new Set(ids.filter(id => !retained.has(id)));
      if (claimed.size) state.runAttachments = state.runAttachments.filter(file => !claimed.has(file.id));
    },

    buildTask(input = {}, previous = null) {
      if (Object.hasOwn(input, "acceptanceCriteria")) throw new Error("不支持的任务字段 acceptanceCriteria");
      if (Object.hasOwn(input, "teamId")) throw new Error("任务不再绑定团队，请将团队员工加入 memberAgentIds");
      if (input.repositorySources !== undefined) throw new Error("不再接受仓库绑定，请将仓库说明写入提示词或任务内容");
      const teamIds = input.teamIds === undefined ? [] : input.teamIds;
      if (
        !Array.isArray(teamIds) || teamIds.some((value) => typeof value !== "string") ||
        new Set(teamIds).size !== teamIds.length
      ) throw new Error("teamIds 必须是不重复的团队 ID 数组");
      if (Object.hasOwn(input, "priority")) throw new Error("priority 已废弃，任务不再使用优先级");
      if (
        (input.kind !== undefined && input.kind !== "manual") ||
        ["automationId", "automationTriggerId"].some((key) => Object.hasOwn(input, key))
      ) throw new Error("任务来源只能由自动化调度设置");
      const selectedTeams = teamIds.map((teamId) => {
        const team = getTeam(teamId);
        if (!team || team.status !== "active") throw new Error("请选择存在且可用的团队");
        return team;
      });
      const explicitMembers = memberIds(input.memberAgentIds === undefined ? [] : input.memberAgentIds, {
        active: true,
        empty: true,
      });
      const selectedIds = memberIds([
          ...new Set([
            ...explicitMembers,
            ...selectedTeams.flatMap((team) =>
              teamMembers(team).filter((agentId) => currentEmployee(agentId)?.status === "active")
            ),
          ]),
        ], { active: true }),
        members = selectedIds.map(getAgent);
      const managerAgentId = input.managerAgentId;
      if (typeof managerAgentId !== "string" || !selectedIds.includes(managerAgentId)) {
        throw new Error("请选择所选员工中的一位作为任务经理（managerAgentId）");
      }
      if (input.workflowTemplateId != null && typeof input.workflowTemplateId !== "string") {
        throw new Error("工作流 ID 必须是字符串或 null");
      }
      const templateId = input.workflowTemplateId?.trim() || null;
      const template = templateId ? journal.get("workflowTemplates", templateId) : {
        id: null,
        name: "默认协作",
        description: "按任务目标和成员能力协作，由经理推进交接并提交验收。",
        nodes: [{
          id: "delivery",
          title: "完成任务",
          staffingGuidance:
            "经理根据任务目标和成员能力安排执行，成员完成后明确交接；需要更多工作时继续协调，交付后提交验收。",
          deliverable: "完成用户要求，如实说明交付结果与尚未解决的问题。",
          artifactPaths: [],
          dependsOn: [],
          handoffFrom: [],
        }],
      };
      if (!template) throw new Error("工作流不存在");
      assertWorkflowBranches(template);
      const workspaceRoot = this.getWorkspaceSettings().workspaceRoot, taskId = previous?.id || "task_" + randomUUID();
      if (workspaceRoot && input.workspacePath !== undefined) throw new Error("工作目录由系统自动分配，不能为任务指定");
      const workspacePath = previous?.workspacePath ||
        (workspaceRoot ? resolve(workspaceRoot, "tasks", taskId) : text(input.workspacePath, "任务工作目录"));
      if (!workspaceRoot && (!isAbsolute(workspacePath) || !statSync(resolve(workspacePath)).isDirectory())) {
        throw new Error("任务工作目录必须是存在的绝对路径");
      }
      const memberSnapshots = members.filter((member) => member.id !== managerAgentId).map((member) =>
        withRoleSnapshot(employeeConfiguration(member))
      );
      const managerSnapshot = withRoleSnapshot(employeeConfiguration(getAgent(managerAgentId)));
      const repositories = { repositorySources: [], repositoryBindings: {} }, effectiveTemplate = clone(template);
      effectiveTemplate.nodes.forEach((node) => {
        node.staffingGuidance ||= node.ownerRole
          ? `适合由熟悉${node.ownerRole}相关工作的成员承担；请结合成员提示词和能力判断。`
          : `选择能够完成「${node.title}」交付的成员。`;
        node.repositoryPath = null;
      });
      const nodeAssignments = input.nodeAssignments
        ? assignments(
          { memberAgentIds: selectedIds.filter((value) => value !== managerAgentId) },
          effectiveTemplate,
          input.nodeAssignments,
        )
        : {};
      const item = {
        id: taskId,
        ...(previous?.access ? { access: clone(previous.access) } : {}),
        workspaceManaged: previous ? previous.workspaceManaged : Boolean(workspaceRoot),
        repositoryMode: "workspace",
        ...repositories,
        memberAgentIds: selectedIds,
        memberSnapshots,
        managerSnapshot,
        title: text(input.title, "任务标题"),
        objective: text(input.objective, "任务目标"),
        workspacePath: resolve(workspacePath),
        kind: "manual",
        projectId: resolveProject(input.projectId ?? null, previous?.projectId),
        workflowTemplateId: template.id,
        workflowSnapshot: effectiveTemplate,
        nodeAssignments,
        deliveryAuthorization: null,
        managerAgentId,
        managerRuntime: runtime(input.managerRuntime || managerSnapshot.runtime),
        status: "backlog",
        archivedAt: null,
        createdAt: previous?.createdAt || now(),
        updatedAt: now(),
      };
      return item;
    },

    createTask(input = {}, access = null) {
      return this.transaction(() => {
        const item = this.buildTask(this.withNewProject(input));
        this.bindTaskAttachments(item, input.attachmentIds);
        if (access) item.access = clone(access);
        if (input.sourceChat) this.linkCommunicationTask(input.sourceChat, item);
        state.tasks.push(item);
        return clone(item);
      });
    },

    withNewProject(input) {
      if (!input.newProject) return input;
      if (input.projectId != null) throw new Error("已有项目和新项目不可同时指定");
      const { newProject, ...fields } = input;
      return { ...fields, projectId: this.createProject(newProject).id };
    },

    updateTask(taskId, input = {}) {
      const current = getTask(taskId);
      if (!current) throw new Error("任务不存在");
      if (current.kind !== "manual" || current.status !== "backlog" || current.archivedAt || taskRuns(taskId).length) {
        throw new Error("只有尚未启动的普通任务草稿可以编辑");
      }
      assertContract(input, tasks.update.body);
      const fields = Object.keys(tasks.update.body.properties);
      const next = Object.fromEntries(fields.filter((key) => key !== "teamIds").map((key) => [key, current[key]]));
      // Providing either selector replaces the selection; teams remain only an
      // input convenience and are never retained as a live Task binding.
      if (Object.hasOwn(input, "memberAgentIds") || Object.hasOwn(input, "teamIds")) next.memberAgentIds = [];
      return this.transaction(() => {
        const candidate = this.buildTask({ ...next, ...this.withNewProject(input) }, current);
        this.bindTaskAttachments(candidate, input.attachmentIds, current);
        Object.assign(current, candidate);
        save();
        return taskReadModel(current);
      });
    },

    setTaskPinned(taskId, pinned) {
      const task = getTask(taskId);
      if (!task || task.kind === "automation" || task.archivedAt) throw Error("只能置顶任务中心的任务");
      if (Boolean(task.pinnedAt) !== pinned) {
        task.pinnedAt = pinned ? now() : null;
        save();
      }
      return taskReadModel(task);
    },

    archiveTask(taskId) {
      const current = getTask(taskId);
      if (!current) throw new Error("任务不存在");
      if (current.status !== "done") throw new Error("只有已完成任务可以归档");
      if (current.archivedAt) throw new Error("任务已经归档");
      if (journal.select("runs", "taskId", taskId).some((run) => !this.canCompleteRun(run.id))) {
        throw new Error("仍有未结束协作，不能归档");
      }
      current.pinnedAt = null;
      current.archivedAt = now();
      current.updatedAt = current.archivedAt;
      const latestRun = taskRuns(taskId)[0];
      addEvent({
        type: "task.archived",
        runId: latestRun?.id || null,
        message: `任务「${current.title}」已归档，交付记录仍可查看。`,
        data: { taskId, archivedAt: current.archivedAt },
      });
      save();
      return taskReadModel(current);
    },

    unarchiveTask(taskId) {
      const current = getTask(taskId);
      if (!current) throw new Error("任务不存在");
      if (!current.archivedAt) throw new Error("任务尚未归档");
      current.archivedAt = null;
      current.updatedAt = now();
      const latestRun = taskRuns(taskId)[0];
      addEvent({
        type: "task.unarchived",
        runId: latestRun?.id || null,
        message: `任务「${current.title}」已恢复至任务中心。`,
        data: { taskId },
      });
      save();
      return taskReadModel(current);
    },
  };
}
