// Fixed Runtime profiles, Git credentials, installed plugins and MCP catalogs.
import { RUNTIME_IDS } from "../../../client/runtime-providers.mjs";
import { diagnostic } from "../../diagnostics.mjs";
import { probeRuntime } from "../../runtime/probe.mjs";
import { runtimeInstalled } from "../../runtime/cli-environment.mjs";
import { runtimeModelCatalog, assertModelEffort } from "../../runtime/model-catalog.mjs";
import { createConfigurationStore } from "../../configuration-store.mjs";
import { readJson, sendJson } from "../json.mjs";

// Serialize manual imports through preparation and commit, so simultaneous
// first imports cannot both miss the existing catalog entry.
function importExtensions(app, prepare) {
  const { marketplace } = app;
  const operation = app.extensionImportTail.then(async () => {
    const targetStore = app.store,
      result = await prepare();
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
function extensionPage(app, kind, searchParams) {
  const { storage, databasePath } = app;
  if (
    [...searchParams.keys()].some((key) => !["page", "search", "usage"].includes(key)) ||
    ["page", "search", "usage"].some((key) => searchParams.getAll(key).length > 1)
  )
    throw new Error("目录查询只接受 page、search 与 usage");
  const rawPage = searchParams.get("page") ?? "1";
  if (!/^[1-9][0-9]*$/.test(rawPage)) throw new Error("page 必须为正整数");
  const input = { page: Number(rawPage), search: searchParams.get("search") || "", usage: searchParams.get("usage") || "all" };
  if (!["all", "unused"].includes(input.usage) || !Number.isSafeInteger(input.page) || input.search.length > 200) throw new Error("目录查询参数无效");
  const businessAvailable = app.store && !app.businessFailure;
  if (!businessAvailable && input.usage === "unused") throw new Error("业务资料不可用，无法确认扩展使用情况");
  if (!businessAvailable) app.configurationPreview ||= createConfigurationStore({ directory: storage.controlRoot, databasePath, readOnly: true });
  const { items, ...pagination } = businessAvailable ? app.store.queryExtensions(kind, input) : app.configurationPreview.query(kind, input);
  return { ...pagination, [kind === "plugin" ? "plugins" : "entries"]: items };
}

// Per-model effort validation uses the real catalog when the saved model is
// listed; manual models and catalog outages keep capability unknown (no
// invented rejection). Store still enforces the provider vocabulary.
async function assertRuntimeEffortSupport(input) {
  const effort = typeof input?.effort === "string" ? input.effort.trim() : "";
  const model = typeof input?.model === "string" ? input.model.trim() : "";
  const provider = input?.provider || "claude-code";
  if (!effort || !model || !RUNTIME_IDS.includes(provider) || !runtimeInstalled(provider)) return;
  const catalog = await runtimeModelCatalog({ provider }).catch((error) => {
    diagnostic("settings.model_catalog_validation_skipped", { error });
    return null;
  });
  assertModelEffort(catalog, model, effort);
}

/** Get runtime models. */
async function getRuntimeModels({ response, searchParams }) {
  const provider = searchParams.get("provider") || "";
  if (!RUNTIME_IDS.includes(provider)) throw new Error("provider 必须是已支持的 Runtime ID");
  if (searchParams.has("executable")) throw new Error("固定 Runtime 不接受自定义 executable");
  if (!runtimeInstalled(provider)) throw new Error("Runtime 未安装或当前客户端找不到可执行文件；安装并配置 PATH 后重新打开客户端");
  if (searchParams.has("refresh") && searchParams.get("refresh") !== "true") throw new Error("refresh 必须为 true");
  sendJson(response, 200, await runtimeModelCatalog({ provider }, { refresh: searchParams.get("refresh") === "true" }));
  return true;
}

/** List runtime profiles. */
function listRuntimeProfiles({ app, response }) {
  sendJson(response, 200, { profiles: app.store.listRuntimeProfiles() });
  return true;
}

/** Reject runtime creation. */
async function rejectRuntimeCreation({ request }) {
  const input = await readJson(request);
  throw new Error("Runtime 固定为 Claude Code、Codex 和 DeepSeek Harness，不支持新增");
}

/** Save runtime profile. */
async function saveRuntimeProfile({ app, request, response, params }) {
  const input = await readJson(request);
  const previous = app.store.listRuntimeProfiles().find((item) => item.id === params.id);
  if (
    previous &&
    (Object.hasOwn(input, "model") || Object.hasOwn(input, "effort")) &&
    Object.keys(input).every((key) => ["model", "effort", "enabled"].includes(key))
  )
    await assertRuntimeEffortSupport({ ...previous, ...input, provider: previous.provider });
  sendJson(response, 200, app.store.saveRuntimeProfile(input, params.id));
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
  app.store.assertRuntimeEnabled(profile);
  if (app.runtimeTestActive) {
    sendJson(response, 409, { error: "已有连接测试正在执行，请等待完成" });
    return true;
  }
  app.runtimeTestActive = true;
  try {
    sendJson(response, 200, await probeRuntime(profile));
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
    const input = await readJson(request);
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length) throw new Error("更新全部不接受配置字段");
    void pluginUpdates.check();
  }
  sendJson(response, request.method === "POST" ? 202 : 200, pluginUpdates.status());
  return true;
}

/** Mcp catalog. */
async function mcpCatalog({ app, request, response, searchParams }) {
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  const input = request.method === "POST" ? await readJson(request) : null;
  const result =
    request.method === "GET"
      ? extensionPage(app, "mcp", searchParams)
      : await importExtensions(app, () => marketplace.add({ ...input, kind: "mcp", visibility: "market" }));

  sendJson(response, request.method === "GET" ? 200 : 201, result);
  return true;
}

/** Plugin catalog. */
async function pluginCatalog({ app, request, response, searchParams }) {
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  const input = request.method === "POST" ? await readJson(request) : null;
  const result = request.method === "GET" ? extensionPage(app, "plugin", searchParams) : await importExtensions(app, () => marketplace.import(input));

  sendJson(response, request.method === "GET" ? 200 : 201, result);
  return true;
}

/** Check compatibility. */
async function checkCompatibility({ app, request, response, params }) {
  const { marketplace } = app;
  const { kind } = params;
  const id = params.id;
  if (!app.store.getExtension(kind, id)) {
    sendJson(response, 404, { error: "扩展未安装或已删除" });
    return true;
  }
  const input = await readJson(request);
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length) throw new Error("兼容性检查不接受配置字段");
  const detail = await marketplace.detail(id, kind);
  sendJson(response, 200, app.store.refreshExtensionCompatibility(kind, id, detail));
  return true;
}

/** Get mcp tools. */
async function getMcpTools({ app, request, response, params }) {
  const { marketplace } = app;
  response.setHeader("Cache-Control", "no-store");
  if (!app.store.getExtension("mcp", params.id)) {
    sendJson(response, 404, { error: "此 MCP 未安装或已删除" });
    return true;
  }
  const input = await readJson(request);
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => key !== "refresh") ||
    (input.refresh !== undefined && typeof input.refresh !== "boolean")
  )
    throw new Error("工具读取仅接受可选 refresh 布尔值");
  sendJson(response, 200, await marketplace.tools(params.id, input));
  return true;
}

/** Update mcp. */
async function updateMcp({ app, request, response, params }) {
  const { marketplace } = app;
  const previousId = params.id;
  if (!app.store.getExtension("mcp", previousId)) {
    sendJson(response, 404, { error: "此 MCP 未安装或已被更新，请刷新列表" });
    return true;
  }
  const input = await marketplace.mcpEditInput(previousId, await readJson(request));
  const replacement = await marketplace.add(input);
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
    sendJson(
      response,
      200,
      app.store.transaction(() => {
        app.store.registerExtensions([replacement]);
        return app.store.replaceMcpExtension(previousId, replacement, bindings, roleBindings);
      })
    );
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
    await readJson(request);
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
    sendJson(
      response,
      200,
      app.store.transaction(() => {
        const result = app.store.removeExtension({ kind, id: entry.id, name: entry.name });
        for (const role of roles) app.store.updateRole(role.roleId, role);
        return result;
      })
    );
  } else sendJson(response, 200, await marketplace.detail(extensionId, kind));
  return true;
}

export const runtimeRoutes = {
  routes: [
    { method: "GET", path: "/api/settings/runtime-profiles/models", handler: getRuntimeModels },
    { method: "GET", path: "/api/settings/runtime-profiles", handler: listRuntimeProfiles },
    { method: "POST", path: "/api/settings/runtime-profiles", handler: rejectRuntimeCreation },
    { method: "PUT", path: "/api/settings/runtime-profiles/:id", handler: saveRuntimeProfile },
    { method: "DELETE", path: "/api/settings/runtime-profiles/:id", handler: rejectRuntimeDeletion },
    { method: "POST", path: "/api/settings/runtime-profiles/:id/test", handler: testRuntime },
    { method: "GET", path: "/api/runtime/git-credentials", handler: listGitCredentials },
    { method: "PUT", path: "/api/runtime/git-credentials/:provider(github|gitlab)", handler: saveGitCredential },
    { method: "DELETE", path: "/api/runtime/git-credentials/:provider(github|gitlab)", handler: removeGitCredential },
    { method: "GET", path: "/api/runtime/marketplace/updates", handler: pluginUpdateStatus },
    { method: "POST", path: "/api/runtime/marketplace/updates", handler: pluginUpdateStatus },
    { method: "*", path: "/api/runtime/marketplace/updates/settings", handler: removedUpdateSettings },
    { method: "GET", path: "/api/runtime/mcp-marketplace", handler: mcpCatalog },
    { method: "POST", path: "/api/runtime/mcp-marketplace", handler: mcpCatalog },
    { method: "GET", path: "/api/runtime/marketplace", handler: pluginCatalog },
    { method: "POST", path: "/api/runtime/marketplace", handler: pluginCatalog },
    { method: "POST", path: "/api/runtime/marketplace/:id/compatibility", defaults: { kind: "plugin" }, handler: checkCompatibility },
    { method: "POST", path: "/api/runtime/mcp-marketplace/:id/compatibility", defaults: { kind: "mcp" }, handler: checkCompatibility },
    { method: "POST", path: "/api/runtime/mcp-marketplace/:id/tools", handler: getMcpTools },
    { method: "PUT", path: "/api/runtime/mcp-marketplace/:id", handler: updateMcp },
    { method: "GET", path: "/api/runtime/marketplace/:id", defaults: { kind: "plugin" }, handler: extensionDetail },
    { method: "DELETE", path: "/api/runtime/marketplace/:id", defaults: { kind: "plugin" }, handler: extensionDetail },
    { method: "GET", path: "/api/runtime/mcp-marketplace/:id", defaults: { kind: "mcp" }, handler: extensionDetail },
    { method: "DELETE", path: "/api/runtime/mcp-marketplace/:id", defaults: { kind: "mcp" }, handler: extensionDetail }
  ]
};
