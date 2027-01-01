import { runtimeUpdates, nativeCapabilities } from '../../runtime/updates.mjs';
// Fixed Runtime profiles, Git credentials, installed plugins and MCP catalogs.
import { mcps } from "../../../client/contracts/mcps.mjs";
import { plugins } from "../../../client/contracts/plugins.mjs";
import { runtimeProfiles as runtimes } from "../../../client/contracts/runtime-profiles.mjs";
import { RUNTIME_IDS } from "../../../client/runtime-providers.mjs";
import { diagnostic } from "../../diagnostics.mjs";
import { probeRuntime } from "../../runtime/probe.mjs";
import { runtimeInstalled } from "../../runtime/cli-environment.mjs";
import { runtimeModelCatalog, assertModelEffort } from "../../runtime/model-catalog.mjs";
import { createConfigurationStore } from "../../configuration-store.mjs";
import { readJson, sendJson } from "../json.mjs";

// Serialize manual imports through preparation and commit, so simultaneous
// first imports cannot both miss the existing catalog entry.
function importExtensions(app, prepare, expectedStore=app.store) {
  const { marketplace } = app;
  const operation = app.extensionImportTail.then(async () => {
    if(app.store!==expectedStore || app.resettingData) throw new Error("实例正在重置，本次导入未应用");
    const targetStore = app.store,
      result = await prepare();
    if(result.unchanged) return result;
    const candidates = result.plugins ? [...result.plugins, ...result.mcps] : [result];
    try {
      const plan = targetStore.planExtensionImport(candidates, targetStore.listExtensions());
      const bindings = await Promise.all(
        plan.bindings.map(async (binding) => ({
          agentId: binding.agentId,
          previousRuntime: binding.previousRuntime,
          runtime: {
            profileId: binding.previousRuntime.profileId,
            ...(await marketplace.resolve(binding.selection, binding.previousRuntime.provider))
          }
        }))
      );
      if (app.store !== targetStore || app.resettingData) throw new Error("实例正在重置，本次导入未应用");
      const roleBindings = await marketplace.resolveRoleReplacements(targetStore.listRoles(), plan.replacements);
      return targetStore.transaction(() => {
        targetStore.registerExtensions(candidates);
        return { ...result, ...targetStore.replaceImportedExtensions(plan.replacements, bindings, roleBindings) };
      });
    } catch (error) {
      if (error.committed) throw error;
      if(result.source?.local) await marketplace.removeLocalRuntime(result.id,true);
      for (const item of candidates)
        try {
          targetStore.removeExtension(item);
        } catch (cleanupError) {
          diagnostic("extensions.import_cleanup_failed", { error: cleanupError });
        }
      throw error;
    }
  });
  app.extensionImportTail = operation.catch(() => {});
  return operation;
}

/** Read the catalog from the business store or the startup configuration preview. */
function extensionPage(app, kind, input) {
  const { storage, databasePath } = app;
  const businessAvailable = app.store && !app.businessFailure;
  if (!businessAvailable && input.usage === "unused") throw new Error("业务资料不可用，无法确认扩展使用情况");
  if (!businessAvailable) app.configurationPreview ||= createConfigurationStore({ directory: storage.controlRoot, databasePath, readOnly: true });
  const { items, ...pagination } = businessAvailable ? app.store.queryExtensions(kind, input) : app.configurationPreview.query(kind, input);
  return { ...pagination, [kind === "plugin" ? "plugins" : "entries"]: items };
}

// Per-model effort validation uses the real catalog when the saved model is
// listed; manual models and catalog outages keep capability unknown (no
// invented rejection). Store still enforces the provider vocabulary.
export async function assertRuntimeEffortSupport(input, configuredEnvironment = {}) {
  const effort = typeof input?.effort === "string" ? input.effort.trim() : "";
  const model = typeof input?.model === "string" ? input.model.trim() : "";
  const provider = input?.provider || "claude-code";
  if (!effort || !model || !RUNTIME_IDS.includes(provider) || !runtimeInstalled(provider)) return;
  const catalog = await runtimeModelCatalog({ provider }, {environment:{...process.env, ...configuredEnvironment}}).catch((error) => {
    diagnostic("settings.model_catalog_validation_skipped", { error });
    return null;
  });
  assertModelEffort(catalog, model, effort);
}

/** Get runtime models. */
async function getRuntimeModels({ app, response, query: { provider, refresh = false } }) {
  if (!runtimeInstalled(provider)) throw new Error("Runtime 未安装或当前客户端找不到可执行文件；安装并配置 PATH 后重新打开客户端");
  sendJson(response, 200, await runtimeUpdates.invoke(provider,()=>runtimeModelCatalog({ provider }, { refresh, environment:{...process.env,...app.store.runtimeEnvironment(`runtime_${provider}`)} })));
  return true;
}

/** List runtime profiles. */
function listRuntimeProfiles({ app, response }) {
  sendJson(response, 200, { profiles: app.store.listRuntimeProfiles() });
  return true;
}

function maintenance(action) {
  return async ({app,response,params}) => {
    const profile = app.store.listRuntimeProfiles().find(item=>item.id===params.id);
    if (!profile) throw new Error('Runtime 配置不存在');
    if (action==='upgrade' && app.runtimeTestActive) throw new Error('请等待连接测试结束');
    const state = action==='update-status' ? await runtimeUpdates.snapshot(profile.provider) : runtimeUpdates.start(profile.provider,action);
    sendJson(response,200,state);
    return true;
  };
}

/** Reject runtime creation. */
async function rejectRuntimeCreation({ request }) {
  const input = await readJson(request);
  throw new Error("Runtime 固定为 Claude Code、Codex 和 DeepSeek Harness，不支持新增");
}

/** Save runtime profile. */
async function saveRuntimeProfile({ app, body: input, response, params }) {
  const previous = app.store.listRuntimeProfiles().find((item) => item.id === params.id);
  if (previous && ("model" in input || "effort" in input))
    await runtimeUpdates.invoke(previous.provider,()=>assertRuntimeEffortSupport({ ...previous, ...input, provider: previous.provider }, app.store.runtimeEnvironment(params.id, null, input.environment)));
  if (runtimeUpdates.updating(previous?.provider)) throw new Error('Runtime 正在更新，请稍后重试');
  const saved = app.store.saveRuntimeProfile(input, params.id);
  if (!previous.enabled && saved.enabled && runtimeInstalled(saved.provider)) {
    await nativeCapabilities.refresh(saved.provider);
    runtimeUpdates.checkIfIdle(saved.provider);
  }
  sendJson(response, 200, saved);
  return true;
}

/** Reject runtime deletion. */
function rejectRuntimeDeletion() {
  throw new Error("固定 Runtime 不能删除，请使用 enabled 开关");
}

/** Test runtime. */
async function testRuntime({ app, response, params }) {
  const profile = app.store.listRuntimeProfiles().find((item) => item.id === params.id);
  if (!profile) throw new Error("Runtime 配置不存在");
  if (runtimeUpdates.updating(profile.provider)) throw new Error('Runtime 正在更新，请稍后重试');
  app.store.assertRuntimeEnabled(profile);
  if (app.runtimeTestActive) {
    sendJson(response, 409, { error: "已有连接测试正在执行，请等待完成" });
    return true;
  }
  app.runtimeTestActive = true;
  try {
    sendJson(response, 200, await probeRuntime(profile, {configuredEnvironment:app.store.runtimeEnvironment(profile.id)}));
  } finally {
    app.runtimeTestActive = false;
  }
  return true;
}

/** List git credentials. */
async function listGitCredentials({ app, response }) {
  const { runtimeConfiguration } = app;
  sendJson(response, 200, await runtimeConfiguration.listGitCredentials());
  return true;
}

/** Save git credential. */
async function saveGitCredential({ app, request, response, params }) {
  const { runtimeConfiguration } = app;
  sendJson(response, 200, await runtimeConfiguration.saveGitCredential(params.provider, (await readJson(request)).token));
  return true;
}

/** Remove git credential. */
async function removeGitCredential({ app, request, response, params }) {
  const { runtimeConfiguration } = app;
  await readJson(request);
  sendJson(response, 200, await runtimeConfiguration.removeGitCredential(params.provider));
  return true;
}

/** Removed update settings. */
async function removedUpdateSettings({ request, response }) {
  if (request.method !== "GET") await readJson(request);
  sendJson(response, 410, { error: "插件自动更新设置已移除；请在插件页手动更新全部" });
  return true;
}

/** Plugin update status. */
async function pluginUpdateStatus({ app, request, response }) {
  const { pluginUpdates } = app;
  if (request.method === "POST") {
    void pluginUpdates.check();
  }
  sendJson(response, request.method === "POST" ? 202 : 200, pluginUpdates.status());
  return true;
}

/** Mcp catalog. */
async function mcpCatalog({ app, request, body: input, response, query }) {
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  let result;
  if(request.method==="GET") {
    const {online,...filters}=query;
    result=online ? await marketplace.onlineCatalog(filters,"mcp") : extensionPage(app,"mcp",filters);
  } else {
    const store=app.store;
    result=await importExtensions(app,()=>input.catalogId
      ? marketplace.installOnline(input,()=>store.listExtensions())
      : marketplace.add({...input,kind:"mcp",visibility:"market"}),store);
    for(const prior of result.replacements || []) {
      await marketplace.forgetOAuth(prior.previousId);
      await marketplace.removeLocalRuntime(prior.previousId);
    }
    const {oauth}=await marketplace.detail(result.id,'mcp');
    if(oauth)result.oauth=oauth;
  }
  sendJson(response, request.method === "GET" ? 200 : 201, result);
  return true;
}

/** Plugin catalog. */
async function pluginCatalog({ app, request, body: input, response, query }) {
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  let result;
  if (request.method === "GET") {
    const {online, ...filters}=query;
    result = online ? await marketplace.onlineCatalog(filters) : extensionPage(app, "plugin", filters);
  }
  else if(input.catalogId) {
    const store=app.store;
    result=await marketplace.import(input,{},prepare=>importExtensions(app,prepare,store));
  }
  else result = await importExtensions(app, () => marketplace.import(input));

  sendJson(response, request.method === "GET" ? 200 : 201, result);
  return true;
}

/** Check compatibility. */
async function checkCompatibility({ app, response, params }) {
  const { marketplace } = app;
  const { kind } = params;
  const id = params.id;
  if (!app.store.getExtension(kind, id)) {
    sendJson(response, 404, { error: "扩展未安装或已删除" });
    return true;
  }
  const detail = await marketplace.detail(id, kind);
  sendJson(response, 200, app.store.refreshExtensionCompatibility(kind, id, detail));
  return true;
}

/** Get mcp tools. */
async function getMcpTools({ app, body, response, params, context }) {
  if (body.oauth && context?.remote) {
    sendJson(response,403,{error:'请在运行 Baton 的本机管理 MCP 授权'});
    return true;
  }
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  if (!app.store.getExtension("mcp", params.id)) {
    sendJson(response, 404, { error: "此 MCP 未安装或已删除" });
    return true;
  }
  sendJson(response, 200, await marketplace.tools(params.id, { ...body, interactive: !context?.remote }));
  return true;
}

/** Update mcp. */
async function updateMcp({ app, body, response, params }) {
  const { marketplace } = app;
  const previousId = params.id;
  if (!app.store.getExtension("mcp", previousId)) {
    sendJson(response, 404, { error: "此 MCP 未安装或已被更新，请刷新列表" });
    return true;
  }
  const input = await marketplace.mcpEditInput(previousId, body);
  const replacement = await marketplace.add(input);
  let updated;
  try {
    const users = app.store.listAgents().filter((item) => item.runtime?.extensionSelection?.mcpIds?.includes(previousId));
    const bindings = await Promise.all(
      users.map(async (item) => ({
        agentId: item.id,
        previousRuntime: item.runtime,
        runtime: {
          profileId: item.runtime.profileId,
          ...(await marketplace.resolve(
            {
              ...item.runtime.extensionSelection,
              mcpIds: item.runtime.extensionSelection.mcpIds.map((id) => (id === previousId ? replacement.id : id))
            },
            item.runtime.provider
          ))
        }
      }))
    );
    const roleBindings = await marketplace.resolveRoleReplacements(app.store.listRoles(), [{ kind: "mcp", previousId, id: replacement.id }]);
    updated=app.store.transaction(() => {
        app.store.registerExtensions([replacement]);
        return app.store.replaceMcpExtension(previousId, replacement, bindings, roleBindings);
      });

  } catch (error) {
    if (error.committed) throw error;
    // Failed candidates are hidden, not used to rewrite any frozen files.
    try {
      app.store.removeExtension({ kind: "mcp", id: replacement.id, name: replacement.name });
    } catch (cleanupError) {
      diagnostic("mcp.edit_cleanup_failed", { error: cleanupError });
    }
    throw error;
  }
  await marketplace.forgetOAuth(previousId);
  const {oauth}=await marketplace.detail(updated.id,'mcp');
  sendJson(response,200,oauth ? {...updated,oauth} : updated);
  return true;
}

/** Extension detail. */
async function extensionDetail({ app, request, response, params }) {
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  const { kind } = params;
  const extensionId = params.id;
  const entry = app.store.getExtension(kind, extensionId);
  if (!entry) {
    sendJson(response, 404, { error: "此插件或 MCP 未安装或已删除" });
    return true;
  }
  if (request.method === "DELETE") {
    const key = kind === "plugin" ? "pluginIds" : "mcpIds";
    const roles = await Promise.all(
      app.store
        .listRoles()
        .filter((role) => role.extensionSelection[key].includes(entry.id))
        .map(async (role) => ({
          roleId: role.id,
          ...(await marketplace.resolveRole({ ...role.extensionSelection, [key]: role.extensionSelection[key].filter((id) => id !== entry.id) }))
        }))
    );
    const removed=app.store.transaction(() => {
        const result = app.store.removeExtension({ kind, id: entry.id, name: entry.name });
        for (const role of roles) app.store.updateRole(role.roleId, role);
        return result;
      });
    if(kind==='mcp'){await marketplace.forgetOAuth(extensionId);await marketplace.removeLocalRuntime(extensionId);}
    sendJson(response,200,removed);
  } else sendJson(response, 200, await marketplace.detail(extensionId, kind));
  return true;
}

export const runtimeRoutes = {
  routes: [
    { method: "GET", path: "/api/settings/runtime-profiles/models", contract: runtimes.models, handler: getRuntimeModels },
    { method: "GET", path: "/api/settings/runtime-profiles", contract: runtimes.list, handler: listRuntimeProfiles },
    { method: "POST", path: "/api/settings/runtime-profiles", handler: rejectRuntimeCreation },
    { method: "PUT", path: "/api/settings/runtime-profiles/:id", contract: runtimes.update, handler: saveRuntimeProfile },
    { method: "DELETE", path: "/api/settings/runtime-profiles/:id", handler: rejectRuntimeDeletion },
    { method: "POST", path: "/api/settings/runtime-profiles/:id/test", contract: runtimes.test, handler: testRuntime },
    { method: "GET", path: "/api/settings/runtime-profiles/:id/update-status", contract: runtimes["update-status"], handler: maintenance("update-status") },
    { method: "POST", path: "/api/settings/runtime-profiles/:id/check-update", contract: runtimes["check-update"], handler: maintenance("check-update") },
    { method: "POST", path: "/api/settings/runtime-profiles/:id/upgrade", contract: runtimes["upgrade"], handler: maintenance("upgrade") },
    { method: "GET", path: "/api/runtime/git-credentials", handler: listGitCredentials },
    { method: "PUT", path: "/api/runtime/git-credentials/:provider(github|gitlab)", handler: saveGitCredential },
    { method: "DELETE", path: "/api/runtime/git-credentials/:provider(github|gitlab)", handler: removeGitCredential },
    { method: "GET", path: "/api/runtime/marketplace/updates", contract: plugins.updates, handler: pluginUpdateStatus },
    { method: "POST", path: "/api/runtime/marketplace/updates", contract: plugins["check-updates"], handler: pluginUpdateStatus },
    { method: "*", path: "/api/runtime/marketplace/updates/settings", handler: removedUpdateSettings },
    { method: "GET", path: "/api/runtime/mcp-marketplace", contract: mcps.list, handler: mcpCatalog },
    { method: "POST", path: "/api/runtime/mcp-marketplace", contract: mcps.create, handler: mcpCatalog },
    { method: "POST", path: "/api/runtime/mcp-marketplace/import", contract: mcps.import, handler: mcpCatalog },
    { method: "GET", path: "/api/runtime/marketplace", contract: plugins.list, handler: pluginCatalog },
    { method: "POST", path: "/api/runtime/marketplace", contract: plugins.import, handler: pluginCatalog },
    { method: "POST", path: "/api/runtime/marketplace/:id/compatibility", defaults: { kind: "plugin" }, contract: plugins["check-compatibility"], handler: checkCompatibility },
    { method: "POST", path: "/api/runtime/mcp-marketplace/:id/compatibility", defaults: { kind: "mcp" }, contract: mcps["check-compatibility"], handler: checkCompatibility },
    { method: "POST", path: "/api/runtime/mcp-marketplace/:id/tools", contract: mcps.tools, handler: getMcpTools },
    { method: "PUT", path: "/api/runtime/mcp-marketplace/:id", contract: mcps.update, handler: updateMcp },
    { method: "GET", path: "/api/runtime/marketplace/:id", defaults: { kind: "plugin" }, contract: plugins.get, handler: extensionDetail },
    { method: "DELETE", path: "/api/runtime/marketplace/:id", defaults: { kind: "plugin" }, contract: plugins.delete, handler: extensionDetail },
    { method: "GET", path: "/api/runtime/mcp-marketplace/:id", defaults: { kind: "mcp" }, contract: mcps.get, handler: extensionDetail },
    { method: "DELETE", path: "/api/runtime/mcp-marketplace/:id", defaults: { kind: "mcp" }, contract: mcps.delete, handler: extensionDetail }
  ]
};
