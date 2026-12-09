import { extensionBinding, runtime, runtimeConnection } from "./inputs.mjs";
import { clone } from "./shared.mjs";
import { dirname, resolve } from "node:path";

// Current employee configuration has no repository binding. Historical Task/Run
// snapshots retain their own repository metadata and startup semantics.
const baseEmployeeConfiguration = (agent) => {
  if (!agent) return agent;
  const { repository, ...employee } = agent;
  return clone(employee);
};

// Bind catalog lookups and validation to this Store instance.
export function createCatalogContext(state, journal, runtimeInstalled) {
  const getAgent = (value) => journal.get("agents", value);
  const employeeConfiguration = (item) =>
    !item ? item : {
      ...baseEmployeeConfiguration(item),
      inheritedExtensionSelection: Object.fromEntries(
        ["pluginIds", "mcpIds"].map((key) => [key, [
          ...new Set((item.roleIds || []).flatMap((id) =>
            state.roles.find((role) => role.id === id)?.extensionSelection?.[key] || []
          )),
        ]]),
      ),
    };
  const roleSnapshotsOf = (roleIds = []) =>
    roleIds.map((roleId) => {
      const role = state.roles.find((item) => item.id === roleId);
      if (!role) throw new Error("绑定的角色不存在，请先在角色管理中创建");
      return { id: role.id, name: role.name, prompt: role.prompt };
    });
  const runtimeWithManifest = (previous, manifest) => {
    const plugins = manifest.filter((ref) => ref.kind === "plugin");
    return {
      ...runtime({
        ...previous,
        extensionSelection: {
          pluginIds: plugins.map((ref) => ref.id),
          mcpIds: manifest.filter((ref) => ref.kind === "mcp").map((ref) => ref.id),
        },
        extensionManifest: manifest,
        skillPaths: plugins.flatMap((ref) => ref.skills.map((path) => resolve(dirname(dirname(ref.path)), path))),
        pluginPaths: previous.provider === "claude-code" ? plugins.map((ref) => dirname(dirname(ref.path))) : [],
        mcpConfigPaths: manifest.filter((ref) => ref.kind === "mcp").map((ref) => ref.path),
        pluginSources: [],
      }),
      profileId: previous.profileId,
    };
  };
  const effectiveRuntime = (employee) => {
    const previous = employee.runtime, refs = new Map((previous.extensionManifest || []).map((ref) => [ref.id, ref]));
    for (const roleId of employee.roleIds || []) {
      const role = state.roles.find((item) => item.id === roleId);
      if (!role) throw new Error("绑定的角色不存在");
      if (!role.extensionSelection?.pluginIds.length && !role.extensionSelection?.mcpIds.length) continue;
      const binding = role.extensionBindings?.[previous.provider];
      if (!binding) throw new Error(`角色「${role.name}」的插件/MCP 不兼容 ${previous.provider}`);
      for (const ref of binding.extensionManifest) refs.set(ref.id, ref);
    }
    return refs.size === (previous.extensionManifest || []).length
      ? clone(previous)
      : runtimeWithManifest(previous, [...refs.values()]);
  };
  const withRoleSnapshot = (snapshot) =>
    !snapshot || snapshot.roleSnapshots !== undefined || snapshot.roleSnapshot !== undefined
      ? snapshot
      : { ...snapshot, runtime: effectiveRuntime(snapshot), roleSnapshots: roleSnapshotsOf(snapshot.roleIds) };
  const roleView = ({ extensionBindings, ...role }) =>
    clone({ ...role, extensionSelection: role.extensionSelection || { pluginIds: [], mcpIds: [] } });
  const validateRoleExtensions = (input) => {
    const selection = input.extensionSelection || { pluginIds: [], mcpIds: [] };
    if (
      !selection || Object.keys(selection).some((key) => !["pluginIds", "mcpIds"].includes(key)) ||
      ["pluginIds", "mcpIds"].some((key) =>
        !Array.isArray(selection[key]) || new Set(selection[key]).size !== selection[key].length
      )
    ) throw new Error("角色插件/MCP 选择无效");
    for (const [kind, key] of [["plugin", "pluginIds"], ["mcp", "mcpIds"]]) {
      for (const id of selection[key]) {
        if (
          !state.extensionCatalog.some((item) => item.kind === kind && item.id === id && !item.deletedAt)
        ) throw new Error("角色所选扩展未安装或已删除");
      }
    }
    const bindings = input.extensionBindings || {};
    if ((selection.pluginIds.length || selection.mcpIds.length) && !Object.keys(bindings).length) {
      throw new Error("角色扩展没有兼容的 Runtime");
    }
    for (const [provider, binding] of Object.entries(bindings)) {
      extensionBinding({ ...binding, provider });
      if (JSON.stringify(binding.extensionSelection) !== JSON.stringify(selection)) {
        throw new Error("角色扩展引用与选择不一致");
      }
    }
    return { extensionSelection: clone(selection), extensionBindings: clone(bindings) };
  };
  const assertRoleBindings = (roleIds) => {
    if (roleIds === undefined) return [];
    if (
      !Array.isArray(roleIds) || roleIds.some((value) => typeof value !== "string") ||
      new Set(roleIds).size !== roleIds.length
    ) throw new Error("roleIds 必须是不重复的角色 ID 数组，清空请使用 []");
    roleSnapshotsOf(roleIds);
    return [...roleIds];
  };
  const profiles = () => state.settings.runtimeProfiles;
  const ensureProfile = (connection) => {
    let item = profiles().find((item) => item.provider === connection.provider);
    if (!item) {
      item = {
        id: `runtime_${connection.provider}`,
        provider: connection.provider,
        model: "",
        effort: "",
        enabled: true,
      };
      profiles().push(item);
    }
    return item;
  };
  const assertRuntimeEnabled = (value) => {
    if (!runtimeInstalled(value?.provider)) {
      throw new Error("Runtime 未安装或当前客户端找不到可执行文件，无法启用或执行");
    }
    const item = profiles().find((item) => item.provider === value?.provider);
    if (!item || item.enabled === false) {
      throw new Error(
        `${
          ({ codex: "Codex", "claude-code": "Claude Code", dsh: "DeepSeek Harness" })[value?.provider] ||
          value?.provider
        } Runtime 已停用，请在设置中启用后重试`,
      );
    }
  };
  const resolveAgentRuntime = (value = {}) => {
    if (!value.profileId) return runtime(value);
    const profile = profiles().find((item) => item.id === value.profileId);
    if (!profile) throw new Error("Runtime 配置不存在，请重新选择");
    // The shared profile owns provider/model/effort; the employee keeps its own
    // executable, which a profile reload must not drop.
    const connection = runtimeConnection({ provider: profile.provider, model: profile.model, effort: profile.effort });
    return { ...runtime({ ...value, ...connection, executable: value.executable ?? null }), profileId: profile.id };
  };
  const bindRuntime = (value = {}) => {
    const resolved = resolveAgentRuntime(value);
    for (const entry of state.extensionRemovals) {
      const selected = resolved.extensionSelection?.[entry.kind === "plugin" ? "pluginIds" : "mcpIds"] || [];
      if (selected.includes(entry.id)) throw new Error(`「${entry.name}」已删除，请重新选择已安装的插件或 MCP`);
    }
    return { ...resolved, profileId: resolved.profileId || ensureProfile(runtimeConnection(resolved)).id };
  };
  const currentEmployee = (value) => {
    const employee = getAgent(value);
    return employee?.status === "deleted" ? null : employee;
  };
  // The former separate team manager is a member in the current read model.
  // Saving a team writes only the current member set; Task/Run snapshots stay intact.
  const teamMembers = (team) =>
    [...new Set([...(team.memberAgentIds || []), team.managerAgentId].filter(Boolean))].filter(currentEmployee);
  function memberIds(input, { active = false, empty = false } = {}) {
    if (
      !Array.isArray(input) || input.some((value) => typeof value !== "string") || new Set(input).size !== input.length
    ) throw new Error("memberAgentIds 必须是不重复的数字员工 ID 数组");
    if (
      (!empty && !input.length) ||
      input.some((value) => !currentEmployee(value) || active && currentEmployee(value).status !== "active")
    ) throw new Error(active ? "请选择可用的任务成员，已删除或停用员工不能加入" : "请选择存在的数字员工");
    return [...input];
  }
  function validateTeam(input) {
    if (Object.hasOwn(input, "managerAgentId")) {
      throw new Error("团队不再指定经理，请使用 memberAgentIds；在任务中显式选择 managerAgentId");
    }
    return { memberAgentIds: memberIds(input.memberAgentIds, { empty: true }) };
  }
  return {
    getAgent,
    employeeConfiguration,
    effectiveRuntime,
    withRoleSnapshot,
    roleSnapshotsOf,
    roleView,
    validateRoleExtensions,
    assertRoleBindings,
    profiles,
    ensureProfile,
    assertRuntimeEnabled,
    resolveAgentRuntime,
    bindRuntime,
    currentEmployee,
    teamMembers,
    memberIds,
    validateTeam,
    runtimeWithManifest,
  };
}
