import { runtimeProfiles, environmentEntries } from "../../client/contracts/runtime-profiles.mjs";
import { workflows } from "../../client/contracts/workflows.mjs";
import { agent, roleName, runtimeConnection, assertContract, workflow } from "./inputs.mjs";
import { clone, humanMember, id, now, text } from "./shared.mjs";
import { protectedRuntimeEnvironment } from "../runtime/cli-environment.mjs";
import { isAbsolute, resolve } from "node:path";

// Values live only in the private configuration document. A name without a
// value retains the saved secret, so clients can edit it without reading it.
function replaceEnvironment(previous = {}, entries) {
  if (entries === undefined) return previous;
  assertContract(entries, environmentEntries);
  const next = new Map();
  for (const { name, value } of entries) {
    if (protectedRuntimeEnvironment.test(name) || (name === "prototype" || Object.hasOwn(Object.prototype, name)))
      throw new Error("此环境变量名称由平台保留");
    if (next.has(name)) throw new Error("环境变量名称不能重复");
    if (value === undefined && !Object.hasOwn(previous, name)) throw new Error("新增环境变量需要填写值");
    next.set(name, value ?? previous[name]);
  }
  return Object.fromEntries(next);
}

// Read and update the workspace and fixed Runtime settings.
import { runtimeCapabilities } from "../../client/runtime-providers.mjs";

export function settingsCommands(
  {
    addEvent,
    assertRuntimeEnabled,
    profiles,
    resolveAgentRuntime,
    runtimeInstalled,
    state,
    workspaceRoot,
    workspaceRootAuthoritative,
  },
) {
  return {
    getWorkspaceSettings() {
      return workspaceRootAuthoritative ? { workspaceRoot, source: "startup" } : {
        workspaceRoot: state.settings?.workspaceRoot || workspaceRoot,
        source: state.settings?.workspaceRoot ? "saved" : "startup",
      };
    },

    listRuntimeProfiles() {
      return clone(
        profiles().map((item) => {
          const installed = runtimeInstalled(item.provider);
          return {
            id: item.id,
            provider: item.provider,
            capabilities: runtimeCapabilities(item.provider, item.model),
            installed,
            enabled: installed && item.enabled !== false,
            model: item.model || "",
            effort: item.effort || "",
            ...(item.environment && {environmentKeys:Object.keys(item.environment)}),
            employeeCount: state.agents.filter((agent) =>
              agent.status !== "deleted" && agent.runtime.profileId === item.id
            ).length,
          };
        }),
      );
    },

    runtimeEnvironment(profileId, agentId, edits) {
      const profile = profiles().find(item => item.id === profileId);
      const employee = state.settings.employeeEnvironments?.[agentId];
      const base = profile?.environment || {};
      if (!agentId) return { ...replaceEnvironment(base, edits) };
      const own = employee?.profileId === profileId ? employee.values : {};
      return { ...base, ...replaceEnvironment(own, edits) };
    },

    resolveAgentRuntime(value) {
      return clone(resolveAgentRuntime(value));
    },

    assertRuntimeEnabled(value) {
      assertRuntimeEnabled(value);
    },

    saveRuntimeProfile(input, profileId) {
      assertContract(input, runtimeProfiles.update.body);
      const previous = profiles().find((item) => item.id === profileId);
      if (!previous) throw new Error("Runtime 配置不存在；仅可更新固定的 Claude Code/Codex/DeepSeek Harness");
      if (Object.hasOwn(input, "enabled") && !runtimeInstalled(previous.provider)) {
        throw new Error("Runtime 未安装或当前客户端找不到可执行文件，不能改变可用开关");
      }
      const connection = runtimeConnection({
        provider: previous.provider,
        model: input.model ?? previous.model,
        effort: input.effort ?? previous.effort,
      });
      const environment = replaceEnvironment(previous.environment, input.environment);
      return this.transaction(() => {
        Object.assign(previous, {
          ...(input.environment !== undefined && {environment}),
          model: connection.model,
          effort: connection.effort,
          enabled: input.enabled ?? (previous.enabled !== false),
        });
        delete previous.name;
        delete previous.executable;
        delete previous.profile;
        for (
          const employee of state.agents.filter((agent) =>
            agent.status !== "deleted" && agent.runtime.profileId === previous.id
          )
        ) employee.runtime = resolveAgentRuntime(employee.runtime);
        addEvent({
          type: "settings.runtime_updated",
          actor: humanMember,
          message: "人类更新了本机 Runtime 配置",
          data: { profileId: previous.id, enabled: previous.enabled },
        });
        return this.listRuntimeProfiles().find((item) => item.id === previous.id);
      });
    },

    updateWorkspaceSettings(input) {
      const path = input?.workspaceRoot;
      if (
        typeof path !== "string" || !isAbsolute(path) || resolve(path) === "/" || path.includes("\0") ||
        path.length > 4096
      ) throw new Error("系统工作根目录必须是非根绝对目录");
      return this.transaction(() => {
        state.settings = { ...state.settings, workspaceRoot: resolve(path) };
        addEvent({
          type: "settings.workspace_updated",
          actor: humanMember,
          message: "人类更新了新任务的默认工作目录",
          data: {},
        });
        return this.getWorkspaceSettings();
      });
    },
  };
}

// Create, edit and delete workflow templates.
export function workflowCommands({ addEvent, journal, save, state }) {
  return {
    createWorkflowTemplate(input = {}) {
      assertContract(input, workflows.create.body);
      const item = workflow(input, { current: true, enforceBranches: true });
      if (state.workflowTemplates.some((candidate) => candidate.name === item.name)) {
        throw new Error("工作流名称必须唯一");
      }
      state.workflowTemplates.push(item);
      save();
      return clone(item);
    },

    updateWorkflowTemplate(templateId, input = {}) {
      const current = journal.get("workflowTemplates", templateId);
      if (!current) throw new Error("工作流不存在");
      assertContract(input, workflows.update.body);
      Object.assign(
        current,
        workflow(input, { templateId, system: current.system, current: true, enforceBranches: true }),
      );
      save();
      return clone(current);
    },

    deleteWorkflowTemplate(templateId) {
      const current = journal.get("workflowTemplates", templateId);
      if (!current) throw new Error("工作流不存在");
      const references = state.tasks.filter((task) => task.workflowTemplateId === templateId);
      if (references.length) throw new Error(`工作流仍被 ${references.length} 个 Task 的冻结快照引用，不能删除`);
      return this.transaction(() => {
        state.workflowTemplates = state.workflowTemplates.filter((item) => item.id !== templateId);
        addEvent({
          type: "configuration.workflow_deleted",
          actor: humanMember,
          message: "人类删除了未使用的工作流",
          data: { workflowTemplateId: templateId },
        });
        return clone(current);
      });
    },
  };
}

// Write employee configuration and retire directory records.
export function employeeCommands(
  { addEvent, assertRoleBindings, bindRuntime, currentEmployee, effectiveRuntime, getAgent, save, state, teamMembers },
) {
  return {
    createAgent(input = {}) {
      if (Object.hasOwn(input, "roleId")) throw new Error("roleId 已废弃，请使用 roleIds 数组");
      if (Object.hasOwn(input, "repository")) throw new Error("员工不再绑定仓库，请将仓库说明写入提示词");
      const name = text(input.name, "数字员工名称"), kind = input.kind === undefined ? "business" : input.kind;
      if (!["business", "manager"].includes(kind)) throw new Error("数字员工类型无效");
      if (input.status !== undefined && !["active", "inactive"].includes(input.status)) {
        throw new Error("数字员工状态无效");
      }
      const item = {
        ...agent(
          id("agent"),
          name,
          input.description?.trim() || "一个等待被赋予使命的数字员工。",
          ["violet", "cyan", "amber", "blue", "green"][state.agents.length % 5],
          input.runtime?.provider || "claude-code",
          kind,
        ),
        systemPrompt: input.systemPrompt?.trim() || input.description?.trim() ||
          "评估输入并完成可核验交付，信息不足时向合适成员咨询。",
        capabilities: Array.isArray(input.capabilities) ? input.capabilities : [],
        roleIds: assertRoleBindings(input.roleIds),
        runtime: bindRuntime(input.runtime),
      };
      effectiveRuntime(item);
      item.status = input.status ?? "active";
      if (input.runtime?.environment !== undefined) {
        const values = replaceEnvironment({}, input.runtime.environment);
        (state.settings.employeeEnvironments ||= {})[item.id] = {profileId:item.runtime.profileId, values};
        item.runtime.environmentKeys = Object.keys(values);
      }
      state.agents.push(item);
      save();
      return clone(item);
    },

    updateAgent(agentId, input = {}) {
      if (Object.hasOwn(input, "roleId")) throw new Error("roleId 已废弃，请使用 roleIds 数组");
      if (Object.hasOwn(input, "repository")) throw new Error("员工不再绑定仓库，请将仓库说明写入提示词");
      const stored = getAgent(agentId), current = clone(stored);
      if (!current || current.status === "deleted") throw new Error("数字员工不存在或已删除");
      if (input.kind !== undefined && !["business", "manager"].includes(input.kind)) {
        throw new Error("员工类型只支持普通员工和项目经理");
      }
      if (input.status !== undefined && !["active", "inactive"].includes(input.status)) {
        throw new Error("数字员工状态无效");
      }
      if (!["business", "manager"].includes(input.kind || current.kind)) {
        throw new Error("旧研发类型已废弃，请显式保存为普通员工");
      }
      delete current.repository;
      if (input.kind) current.kind = input.kind;
      if (input.systemPrompt !== undefined) current.systemPrompt = String(input.systemPrompt).trim();
      if (input.name !== undefined) {
        current.name = text(input.name, "数字员工名称");
        current.initials = Array.from(current.name).slice(0, 2).join("").toUpperCase();
      }
      if (input.description !== undefined) current.description = input.description;
      if (input.capabilities) current.capabilities = input.capabilities;
      if (input.roleIds !== undefined) current.roleIds = assertRoleBindings(input.roleIds);
      if (input.runtime) {
        const sameProfile = input.runtime.profileId && input.runtime.profileId === current.runtime.profileId;
        current.runtime = bindRuntime({
          ...(sameProfile && { modelOverride: current.runtime.modelOverride, effortOverride: current.runtime.effortOverride }),
          ...input.runtime,
        });
      }
      if (input.status) current.status = input.status;
      effectiveRuntime(current);
      const envs = state.settings.employeeEnvironments;
      const saved = envs?.[agentId];
      if (input.runtime?.environment !== undefined) {
        const values = replaceEnvironment(saved?.profileId === current.runtime.profileId ? saved.values : {}, input.runtime.environment);
        (state.settings.employeeEnvironments ||= {})[agentId] = {profileId:current.runtime.profileId, values};
        current.runtime.environmentKeys = Object.keys(values);
      } else if (saved?.profileId === current.runtime.profileId) current.runtime.environmentKeys = Object.keys(saved.values);
      else if (saved) delete envs[agentId];
      Object.assign(stored, current);
      delete stored.repository;
      save();
      return clone(current);
    },

    deleteAgent(agentId) {
      const current = currentEmployee(agentId);
      if (!current) throw new Error("数字员工不存在或已删除");
      return this.transaction(() => {
        this.detachCommunicationMember(agentId);
        current.status = "deleted";
        current.deletedAt = now();
        if (state.settings.employeeEnvironments) delete state.settings.employeeEnvironments[agentId];
        for (const team of state.teams) {
          team.memberAgentIds = teamMembers(team).filter((value) => value !== agentId);
          delete team.managerAgentId;
        }
        addEvent({
          type: "configuration.agent_deleted",
          actor: humanMember,
          message: "人类删除了数字员工；在途任务继续使用冻结成员，历史发言保留",
          data: { agentId },
        });
        return {
          id: agentId,
          name: current.name,
          status: current.status,
          deletedAt: current.deletedAt,
          historyRetained: true,
        };
      });
    },
  };
}

// Read and maintain roles and their extension selections.
export function roleCommands({ addEvent, effectiveRuntime, getRole, roleView, state, validateRoleExtensions }) {
  return {
    listRoles: () => state.roles.map(roleView),
    getRole(roleId) {
      const current = getRole(roleId);
      if (!current) throw new Error("角色不存在");
      return roleView(current);
    },

    createRole(input = {}) {
      const item = {
        id: id("role"),
        name: roleName(input.name),
        prompt: text(input.prompt, "角色提示词"),
        ...validateRoleExtensions(input),
        createdAt: now(),
      };
      return this.transaction(() => {
        state.roles.push(item);
        addEvent({
          type: "configuration.role_created",
          actor: humanMember,
          message: `人类创建了角色「${item.name}」`,
          data: { roleId: item.id },
        });
        return roleView(item);
      });
    },

    updateRole(roleId, input = {}) {
      const current = getRole(roleId);
      if (!current) throw new Error("角色不存在");
      if (input.name === undefined && input.prompt === undefined && input.extensionSelection === undefined) {
        throw new Error("角色更新至少提供名称、提示词或扩展选择");
      }
      return this.transaction(() => {
        if (input.name !== undefined) current.name = roleName(input.name);
        if (input.prompt !== undefined) current.prompt = text(input.prompt, "角色提示词");
        if (input.extensionSelection !== undefined) Object.assign(current, validateRoleExtensions(input));
        for (
          const employee of state.agents.filter((item) => item.status !== "deleted" && item.roleIds.includes(roleId))
        ) effectiveRuntime(employee);
        addEvent({
          type: "configuration.role_updated",
          actor: humanMember,
          message: `人类更新了角色「${current.name}」；新任务与后续沟通投递使用新提示词，冻结历史不变`,
          data: { roleId },
        });
        return roleView(current);
      });
    },

    deleteRole(roleId) {
      const current = getRole(roleId);
      if (!current) throw new Error("角色不存在");
      const users = state.agents.filter((item) => item.status !== "deleted" && item.roleIds.includes(roleId));
      if (users.length) {
        throw new Error(
          `角色仍被数字员工「${users.map((item) => item.name).join("、")}」绑定，请先在员工中解除绑定后再删除`,
        );
      }
      return this.transaction(() => {
        state.roles = state.roles.filter((item) => item.id !== roleId);
        addEvent({
          type: "configuration.role_deleted",
          actor: humanMember,
          message: `人类删除了未被绑定的角色「${current.name}」`,
          data: { roleId, name: current.name },
        });
        return roleView(current);
      });
    },
  };
}

// Manage team records and their employee memberships.
export function teamCommands({ addEvent, getTeam, save, state, teamMembers, validateTeam }) {
  return {
    deleteTeam(teamId) {
      const current = getTeam(teamId);
      if (!current) throw new Error("团队不存在");
      return this.transaction(() => {
        this.detachCommunicationTeam(teamId);
        state.teams = state.teams.filter((item) => item.id !== teamId);
        addEvent({
          type: "configuration.team_deleted",
          actor: humanMember,
          message: "人类删除了团队；任务与群聊成员保持独立",
          data: { teamId },
        });
        return { id: teamId, name: current.name, historyRetained: true };
      });
    },

    createTeam(input = {}) {
      if (input.status !== undefined && !["active", "inactive"].includes(input.status)) throw new Error("团队状态无效");
      const members = validateTeam(input);
      const item = {
        id: id("team"),
        name: text(input.name, "团队名称"),
        mission: input.mission?.trim() || "",
        ...members,
        status: input.status ?? "active",
        createdAt: now(),
      };
      state.teams.push(item);
      save();
      return clone(item);
    },

    updateTeam(teamId, input = {}) {
      const current = getTeam(teamId);
      if (!current) throw new Error("团队不存在");
      if (Object.hasOwn(input, "managerAgentId")) throw new Error("团队不再指定项目经理，请使用 memberAgentIds");
      const next = { ...current, ...input };
      delete next.managerAgentId;
      const members = validateTeam({
        ...next,
        memberAgentIds: input.memberAgentIds === undefined ? teamMembers(current) : input.memberAgentIds,
      });
      if (next.status !== undefined && !["active", "inactive"].includes(next.status)) throw new Error("团队状态无效");
      const name = text(next.name, "团队名称");
      return this.transaction(() => {
        this.detachCommunicationTeam(teamId);
        Object.assign(current, members, { name, mission: next.mission, status: next.status });
        delete current.managerAgentId;
        save();
        return this.listTeams().find((item) => item.id === teamId);
      });
    },
  };
}
