// Serve directory pages, configuration CRUD, history and usage queries.
import { assertRuntimeEffortSupport } from "./runtime.mjs";
import { agents } from "../../../client/contracts/agents.mjs";
import { automations } from "../../../client/contracts/automations.mjs";
import { roles } from "../../../client/contracts/roles.mjs";
import { tasks } from "../../../client/contracts/tasks.mjs";
import { teams } from "../../../client/contracts/teams.mjs";
import { usage } from "../../../client/contracts/usage.mjs";
import { workflows } from "../../../client/contracts/workflows.mjs";
import { manageEmployeeMemory } from "../../memory/binding.mjs";
import { queryHistory } from "../../history/bridge.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Resolve the employee configuration and installed extension selections. */
async function employeeInput(app, input, agentId = null) {
  const { marketplace } = app;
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
    if (ids.some((id) => !app.store.getExtension(kind, id))) throw new Error("所选插件或 MCP 未安装或已删除，请刷新选择");
  }
  const resolved = await marketplace.resolve(selection, profile.provider);
  const { provider, model, executable, profile: cliProfile, effort } = profile;
  const retained = previous?.profileId === profileId ? previous : undefined;
  const modelOverride = (input.runtime?.modelOverride ?? retained?.modelOverride ?? "").trim();
  const effortOverride = (input.runtime?.effortOverride ?? retained?.effortOverride ?? "").trim();
  if (modelOverride || effortOverride) {
    await assertRuntimeEffortSupport({ provider, model: modelOverride || model, effort: effortOverride || effort }, app.store.runtimeEnvironment(profileId, agentId || "new-employee", input.runtime?.environment));
  }
  input.runtime = { ...(input.runtime?.environment !== undefined && {environment:input.runtime.environment}), profileId, provider, model, executable, profile: cliProfile, effort, modelOverride, effortOverride, ...resolved };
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

/** Resolve role extensions and check the resulting employee bindings. */
async function roleInput(app, input, roleId = null) {
  const { marketplace } = app;
  if (input.extensionSelection !== undefined) {
    const selection = input.extensionSelection;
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
function getUsage({ app, response, params, query: { run, ...query } }) {
  const { kind, id } = params;
  const scope = kind ? { [{ tasks: "taskId", agents: "agentId", automations: "automationId" }[kind]]: id, runId: run } : {};
  sendJson(response, 200, app.store.getUsage(scope, query));
  return true;
}

/** Get directory page. */
function getDirectoryPage({ app, response, params, query }) {
  const { collection } = params;
  const { items, ...pagination } = app.store.queryDirectory(collection, query);
  sendJson(response, 200, { [collection]: items, ...pagination });
  return true;
}

async function employeeMemories({app, params, response, query, body, request}) {
  const employee = app.store.getDirectoryItem('agents', params.id);
  const action = {GET:'list', PUT:'correct', DELETE:'forget'}[request.method];
  const result = await manageEmployeeMemory(app.runFiles, employee.id, action, {...query, ...body, id:params.memoryId});
  if (result.body.items) {
    for (const item of result.body.items) item.contextName=app.store.memoryContextName(item);
  }
  sendJson(response, result.status, result.body);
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
function createWorkflow({ app, body, response }) {
  sendJson(response, 201, { workflowTemplate: app.store.createWorkflowTemplate(body) });
  return true;
}

/** Update workflow. */
function updateWorkflow({ app, body, response, params }) {
  sendJson(response, 200, { workflowTemplate: app.store.updateWorkflowTemplate(params.id, body) });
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
async function createRole({ app, body, response }) {
  sendJson(response, 201, { role: app.store.createRole(await roleInput(app, body)) });
  return true;
}

/** Update role. */
async function updateRole({ app, body, response, params }) {
  sendJson(response, 200, { role: app.store.updateRole(params.id, await roleInput(app, body, params.id)) });
  return true;
}

/** Delete role. */
function deleteRole({ app, response, params }) {
  sendJson(response, 200, { role: app.store.deleteRole(params.id) });
  return true;
}

/** Query agent history. */
async function queryAgentHistory({ app, request, response, params }) {
  sendJson(response, 200, await queryHistory(app.store, params.id, params.operation, await readJson(request), app.runFiles));
  return true;
}

/** Create agent. */
async function createAgent({ app, body, response }) {
  sendJson(response, 201, { agent: app.store.createAgent(await employeeInput(app, body)) });
  return true;
}

/** Update agent. */
async function updateAgent({ app, body, response, params }) {
  sendJson(response, 200, { agent: app.store.updateAgent(params.id, await employeeInput(app, body, params.id)) });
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
function createTeam({ app, body, response }) {
  sendJson(response, 201, { team: app.store.createTeam(body) });
  return true;
}

/** Update team. */
function updateTeam({ app, body, response, params }) {
  sendJson(response, 200, { team: app.store.updateTeam(params.id, body) });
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
    { method: "GET", path: "/api/usage", contract: usage, handler: getUsage },
    { method: "GET", path: "/api/tasks/:id([A-Za-z0-9_-]+)/usage", defaults: { kind: "tasks" }, contract: tasks.usage, handler: getUsage },
    { method: "GET", path: "/api/agents/:id([A-Za-z0-9_-]+)/usage", defaults: { kind: "agents" }, contract: agents.usage, handler: getUsage },
    { method: "GET", path: "/api/automations/:id([A-Za-z0-9_-]+)/usage", defaults: { kind: "automations" }, contract: automations.usage, handler: getUsage },
    { method: "GET", path: "/api/tasks", query: "page", defaults: { collection: "tasks" }, contract: tasks.list, handler: getDirectoryPage },
    { method: "GET", path: "/api/agents", query: "page", defaults: { collection: "agents" }, contract: agents.list, handler: getDirectoryPage },
    { method: "GET", path: "/api/roles", query: "page", defaults: { collection: "roles" }, contract: roles.list, handler: getDirectoryPage },
    { method: "GET", path: "/api/teams", query: "page", defaults: { collection: "teams" }, contract: teams.list, handler: getDirectoryPage },
    { method: "GET", path: "/api/workflow-templates", query: "page", defaults: { collection: "workflowTemplates" }, contract: workflows.list, handler: getDirectoryPage },
    { method: "GET", path: "/api/tasks/:id", defaults: { collection: "tasks", key: "task" }, contract: tasks.get, handler: getDirectoryDetail },
    { method: "GET", path: "/api/agents/:id", defaults: { collection: "agents", key: "agent" }, contract: agents.get, handler: getDirectoryDetail },
    { method: "GET", path: "/api/roles/:id", defaults: { collection: "roles", key: "role" }, contract: roles.get, handler: getDirectoryDetail },
    { method: "GET", path: "/api/teams/:id", defaults: { collection: "teams", key: "team" }, contract: teams.get, handler: getDirectoryDetail },
    {
      method: "GET",
      path: "/api/workflow-templates/:id",
      defaults: { collection: "workflowTemplates", key: "workflowTemplate" },
      contract: workflows.get, handler: getDirectoryDetail
    },
    { method: "GET", path: "/api/bootstrap", handler: getBootstrap }
  ]
};

export const workflowAndRoleRoutes = {
  routes: [
    { method: "GET", path: "/api/workflow-templates", contract: workflows.list, handler: listWorkflows },
    { method: "POST", path: "/api/workflow-templates", contract: workflows.create, handler: createWorkflow },
    { method: "PUT", path: "/api/workflow-templates/:id", contract: workflows.update, handler: updateWorkflow },
    { method: "DELETE", path: "/api/workflow-templates/:id", contract: workflows.delete, handler: deleteWorkflow },
    { method: "GET", path: "/api/agents", contract: agents.list, handler: listAgents },
    { method: "GET", path: "/api/roles", contract: roles.list, handler: listRoles },
    { method: "POST", path: "/api/roles", contract: roles.create, handler: createRole },
    { method: "PUT", path: "/api/roles/:id", contract: roles.update, handler: updateRole },
    { method: "DELETE", path: "/api/roles/:id", contract: roles.delete, handler: deleteRole },
    { method: "POST", path: "/api/agents/:id/history/:operation([a-z_]+)", handler: queryAgentHistory }
  ]
};

export const agentAndTeamRoutes = {
  routes: [
    { method: "GET", path: "/api/agents/:id/memories", contract: agents.memories, handler: employeeMemories },
    { method: "PUT", path: "/api/agents/:id/memories/:memoryId", contract: agents['update-memory'], handler: employeeMemories },
    { method: "DELETE", path: "/api/agents/:id/memories/:memoryId", contract: agents['delete-memory'], handler: employeeMemories },
    { method: "POST", path: "/api/agents", contract: agents.create, handler: createAgent },
    { method: "PUT", path: "/api/agents/:id", contract: agents.update, handler: updateAgent },
    { method: "DELETE", path: "/api/agents/:id", contract: agents.delete, handler: deleteAgent },
    { method: "GET", path: "/api/teams", contract: teams.list, handler: listTeams },
    { method: "POST", path: "/api/teams", contract: teams.create, handler: createTeam },
    { method: "PUT", path: "/api/teams/:id", contract: teams.update, handler: updateTeam },
    { method: "DELETE", path: "/api/teams/:id", contract: teams.delete, handler: deleteTeam }
  ]
};
