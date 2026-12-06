// Serve directory pages, configuration CRUD, history and usage queries.
import { queryHistory } from "../../history/bridge.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Validate the employee configuration and resolve installed extension selections. */
async function employeeInput(app, request, agentId = null) {
  const { marketplace } = app;
  const input = await readJson(request);
  const allowed = ["name", "kind", "description", "systemPrompt", "capabilities", "status", "runtime", "roleIds"];
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key)))
    throw new Error("员工配置字段无效，请按当前配置协议提交");
  if (
    input.runtime !== undefined &&
    (!input.runtime ||
      typeof input.runtime !== "object" ||
      Array.isArray(input.runtime) ||
      Object.keys(input.runtime).some((key) => !["profileId", "extensionSelection"].includes(key)))
  )
    throw new Error("员工Runtime仅接受profileId和extensionSelection；扩展只选择已安装插件和MCP");
  const previous = agentId ? app.store.listAgents().find((agent) => agent.id === agentId)?.runtime : undefined;
  if (agentId && !previous) throw new Error("数字员工不存在");
  if (agentId && input.runtime === undefined && input.roleIds === undefined) return input;
  const profileId = Object.hasOwn(input.runtime || {}, "profileId")
    ? input.runtime.profileId
    : (previous?.profileId ?? app.store.listRuntimeProfiles().find((item) => item.provider === "claude-code")?.id);
  const profile = app.store.listRuntimeProfiles().find((item) => item.id === profileId);
  if (!profile) throw new Error("请选择固定 Runtime 的有效 profileId");
  if (!profile.enabled && profileId !== previous?.profileId) throw new Error("Runtime 已停用，请先在设置中启用");
  const selection = Object.hasOwn(input.runtime || {}, "extensionSelection")
    ? input.runtime.extensionSelection
    : (previous?.extensionSelection ?? { pluginIds: [], mcpIds: [] });
  for (const [kind, ids] of [
    ["plugin", selection.pluginIds],
    ["mcp", selection.mcpIds]
  ]) {
    if (!Array.isArray(ids)) throw new Error("插件/MCP 选择无效");
    if (ids.some((id) => !app.store.getExtension(kind, id))) throw new Error("所选插件或 MCP 未安装或已删除，请刷新选择");
  }
  const resolved = await marketplace.resolve(selection, profile.provider);
  const { provider, model, executable, profile: cliProfile, effort } = profile;
  input.runtime = { profileId, provider, model, executable, profile: cliProfile, effort, ...resolved };
  await validateInheritedExtensions(app, {
    ...input,
    roleIds: input.roleIds ?? app.store.listAgents().find((item) => item.id === agentId)?.roleIds ?? []
  });
  return input;
}

/** Resolve role bindings for the selected employee Runtime. */
async function validateInheritedExtensions(app, employee, roles = null) {
  const { marketplace } = app;
  const currentRoles = roles === null;
  roles ||= app.store.listRoles();
  if (!Array.isArray(employee.roleIds)) throw new Error("roleIds 必须是角色 ID 数组");
  const selections = [employee.runtime.extensionSelection];
  for (const id of employee.roleIds) {
    const role = roles.find((item) => item.id === id);
    if (!role) throw new Error("绑定的角色不存在");
    selections.push(role.extensionSelection);
  }
  await marketplace.resolve(
    Object.fromEntries(["pluginIds", "mcpIds"].map((key) => [key, [...new Set(selections.flatMap((item) => item?.[key] || []))]])),
    employee.runtime.provider
  );
  // A newly selected Runtime can derive its missing role plan from the same
  // immutable IDs. Existing target plans and frozen Task/Run facts stay intact.
  if (currentRoles) {
    const provider = employee.runtime.provider;
    for (const id of employee.roleIds) {
      const role = roles.find((item) => item.id === id);
      if ((role.extensionSelection.pluginIds.length || role.extensionSelection.mcpIds.length) && !app.store.hasRoleRuntimeBinding(id, provider))
        app.store.ensureRoleRuntimeBinding(id, provider, role.extensionSelection, await marketplace.resolve(role.extensionSelection, provider));
    }
  }
}

/** Validate role fields and the resulting employee bindings. */
async function roleInput(app, request, roleId = null) {
  const { marketplace } = app;
  const input = await readJson(request);
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !["name", "prompt", "extensionSelection"].includes(key))
  )
    throw new Error("角色配置字段无效，请按当前配置协议提交");
  if (input.extensionSelection !== undefined) {
    const selection = input.extensionSelection;
    if (!selection || ["pluginIds", "mcpIds"].some((key) => !Array.isArray(selection[key]))) throw new Error("角色扩展选择无效");
    for (const [kind, key] of [
      ["plugin", "pluginIds"],
      ["mcp", "mcpIds"]
    ])
      for (const id of selection[key]) if (!app.store.getExtension(kind, id)) throw new Error("角色所选扩展未安装或已删除");
    Object.assign(input, await marketplace.resolveRole(selection));
    const roles = app.store.listRoles().map((role) => (role.id === roleId ? { ...role, ...input } : role));
    for (const employee of app.store.listAgents().filter((item) => item.roleIds.includes(roleId)))
      await validateInheritedExtensions(app, employee, roles);
  }
  return input;
}

/** Allow options. */
function allowOptions({ response }) {
  response.writeHead(204);
  response.end();
  return true;
}

/** Get catalog references. */
function getCatalogReferences({ app, response }) {
  sendJson(response, 200, app.store.getCatalogReferences());
  return true;
}

/** Get overview. */
function getOverview({ app, response }) {
  sendJson(response, 200, app.store.getOverview());
  return true;
}

/** Get usage. */
function getUsage({ app, response, params, searchParams }) {
  const { kind, id } = params;
  const allowed = ["by", "from", "to", "period", ...(kind === "tasks" ? ["run"] : [])];
  for (const [key, value] of searchParams) {
    if (!allowed.includes(key) || !value || searchParams.getAll(key).length !== 1) throw Error("用量查询参数无效");
  }
  const { run, ...query } = Object.fromEntries(searchParams);
  const scope = kind ? { [{ tasks: "taskId", agents: "agentId", automations: "automationId" }[kind]]: id, runId: run } : {};
  sendJson(response, 200, app.store.getUsage(scope, query));
  return true;
}

/** Get directory page. */
function getDirectoryPage({ app, response, params, searchParams }) {
  const { collection } = params;
  const query = Object.fromEntries(searchParams);
  const allowed = ["page", "pageSize", "search", "status", "role", "workflow", "archived"];
  if (Object.keys(query).some((key) => !allowed.includes(key))) throw new Error("目录查询参数无效");
  if (query.archived !== undefined && !["true", "false"].includes(query.archived)) throw new Error("archived 必须为 true 或 false");
  const { items, ...pagination } = app.store.queryDirectory(collection, { ...query, archived: query.archived === "true" });
  sendJson(response, 200, { [collection]: items, ...pagination });
  return true;
}

/** Get directory detail. */
function getDirectoryDetail({ app, response, params }) {
  sendJson(response, 200, { [params.key]: app.store.getDirectoryItem(params.collection, params.id) });
  return true;
}

/** Get bootstrap. */
function getBootstrap({ app, response, searchParams }) {
  sendJson(response, 200, { ...app.store.getBootstrap({ light: searchParams.get("view") === "shell" }), settings: app.store.getWorkspaceSettings() });
  return true;
}

/** List workflows. */
function listWorkflows({ app, response }) {
  sendJson(response, 200, { workflowTemplates: app.store.listWorkflowTemplates() });
  return true;
}

/** Create workflow. */
async function createWorkflow({ app, request, response }) {
  sendJson(response, 201, { workflowTemplate: app.store.createWorkflowTemplate(await readJson(request)) });
  return true;
}

/** Update workflow. */
async function updateWorkflow({ app, request, response, params }) {
  sendJson(response, 200, { workflowTemplate: app.store.updateWorkflowTemplate(params.id, await readJson(request)) });
  return true;
}

/** Delete workflow. */
function deleteWorkflow({ app, response, params }) {
  sendJson(response, 200, { workflowTemplate: app.store.deleteWorkflowTemplate(params.id) });
  return true;
}

/** List agents. */
function listAgents({ app, response }) {
  sendJson(response, 200, { agents: app.store.listAgents() });
  return true;
}

/** List roles. */
function listRoles({ app, response }) {
  sendJson(response, 200, { roles: app.store.listRoles() });
  return true;
}

/** Create role. */
async function createRole({ app, request, response }) {
  sendJson(response, 201, { role: app.store.createRole(await roleInput(app, request)) });
  return true;
}

/** Update role. */
async function updateRole({ app, request, response, params }) {
  sendJson(response, 200, { role: app.store.updateRole(params.id, await roleInput(app, request, params.id)) });
  return true;
}

/** Delete role. */
async function deleteRole({ app, request, response, params }) {
  await readJson(request);
  sendJson(response, 200, { role: app.store.deleteRole(params.id) });
  return true;
}

/** Query agent history. */
async function queryAgentHistory({ app, request, response, params }) {
  sendJson(response, 200, await queryHistory(app.store, params.id, params.operation, await readJson(request), app.runFiles));
  return true;
}

/** Create agent. */
async function createAgent({ app, request, response }) {
  sendJson(response, 201, { agent: app.store.createAgent(await employeeInput(app, request)) });
  return true;
}

/** Update agent. */
async function updateAgent({ app, request, response, params }) {
  sendJson(response, 200, { agent: app.store.updateAgent(params.id, await employeeInput(app, request, params.id)) });
  return true;
}

/** Delete agent. */
function deleteAgent({ app, response, params }) {
  sendJson(response, 200, { agent: app.store.deleteAgent(params.id) });
  return true;
}

/** List teams. */
function listTeams({ app, response }) {
  sendJson(response, 200, { teams: app.store.listTeams() });
  return true;
}

/** Create team. */
async function createTeam({ app, request, response }) {
  sendJson(response, 201, { team: app.store.createTeam(await readJson(request)) });
  return true;
}

/** Update team. */
async function updateTeam({ app, request, response, params }) {
  sendJson(response, 200, { team: app.store.updateTeam(params.id, await readJson(request)) });
  return true;
}

/** Delete team. */
function deleteTeam({ app, response, params }) {
  sendJson(response, 200, { team: app.store.deleteTeam(params.id) });
  return true;
}

export const summaryRoutes = {
  routes: [
    { method: "OPTIONS", path: "*", handler: allowOptions },
    { method: "GET", path: "/api/catalog-references", handler: getCatalogReferences },
    { method: "GET", path: "/api/overview", handler: getOverview },
    { method: "GET", path: "/api/usage", handler: getUsage },
    { method: "GET", path: "/api/tasks/:id([A-Za-z0-9_-]+)/usage", defaults: { kind: "tasks" }, handler: getUsage },
    { method: "GET", path: "/api/agents/:id([A-Za-z0-9_-]+)/usage", defaults: { kind: "agents" }, handler: getUsage },
    { method: "GET", path: "/api/automations/:id([A-Za-z0-9_-]+)/usage", defaults: { kind: "automations" }, handler: getUsage },
    { method: "GET", path: "/api/tasks", query: "page", defaults: { collection: "tasks" }, handler: getDirectoryPage },
    { method: "GET", path: "/api/agents", query: "page", defaults: { collection: "agents" }, handler: getDirectoryPage },
    { method: "GET", path: "/api/roles", query: "page", defaults: { collection: "roles" }, handler: getDirectoryPage },
    { method: "GET", path: "/api/teams", query: "page", defaults: { collection: "teams" }, handler: getDirectoryPage },
    { method: "GET", path: "/api/workflow-templates", query: "page", defaults: { collection: "workflowTemplates" }, handler: getDirectoryPage },
    { method: "GET", path: "/api/tasks/:id", defaults: { collection: "tasks", key: "task" }, handler: getDirectoryDetail },
    { method: "GET", path: "/api/agents/:id", defaults: { collection: "agents", key: "agent" }, handler: getDirectoryDetail },
    { method: "GET", path: "/api/roles/:id", defaults: { collection: "roles", key: "role" }, handler: getDirectoryDetail },
    { method: "GET", path: "/api/teams/:id", defaults: { collection: "teams", key: "team" }, handler: getDirectoryDetail },
    {
      method: "GET",
      path: "/api/workflow-templates/:id",
      defaults: { collection: "workflowTemplates", key: "workflowTemplate" },
      handler: getDirectoryDetail
    },
    { method: "GET", path: "/api/bootstrap", handler: getBootstrap }
  ]
};

export const workflowAndRoleRoutes = {
  routes: [
    { method: "GET", path: "/api/workflow-templates", handler: listWorkflows },
    { method: "POST", path: "/api/workflow-templates", handler: createWorkflow },
    { method: "PUT", path: "/api/workflow-templates/:id", handler: updateWorkflow },
    { method: "DELETE", path: "/api/workflow-templates/:id", handler: deleteWorkflow },
    { method: "GET", path: "/api/agents", handler: listAgents },
    { method: "GET", path: "/api/roles", handler: listRoles },
    { method: "POST", path: "/api/roles", handler: createRole },
    { method: "PUT", path: "/api/roles/:id", handler: updateRole },
    { method: "DELETE", path: "/api/roles/:id", handler: deleteRole },
    { method: "POST", path: "/api/agents/:id/history/:operation([a-z_]+)", handler: queryAgentHistory }
  ]
};

export const agentAndTeamRoutes = {
  routes: [
    { method: "POST", path: "/api/agents", handler: createAgent },
    { method: "PUT", path: "/api/agents/:id", handler: updateAgent },
    { method: "DELETE", path: "/api/agents/:id", handler: deleteAgent },
    { method: "GET", path: "/api/teams", handler: listTeams },
    { method: "POST", path: "/api/teams", handler: createTeam },
    { method: "PUT", path: "/api/teams/:id", handler: updateTeam },
    { method: "DELETE", path: "/api/teams/:id", handler: deleteTeam }
  ]
};
