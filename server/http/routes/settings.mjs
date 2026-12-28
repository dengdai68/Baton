import { runtimeUpdates } from '../../runtime/updates.mjs';
// Connection status, logging, storage maintenance, workspace switching and data reset.
import { storage } from "../../../client/contracts/storage.mjs";
import { closeExecutionBudget } from "../../execution-budget.mjs";
import { randomUUID } from "node:crypto";
import { diagnostic, diagnostics } from "../../diagnostics.mjs";
import { join } from "node:path";
import { storageWorker, cleanRequest } from "../../storage-maintenance.mjs";
import { createStore } from "../../store.mjs";
import { isRunExecuting } from "../../orchestrator.mjs";
import { hasActiveExecution } from "../../runtime/registry.mjs";
import { createCommunicationService } from "../../communication.mjs";
import { validateStorageDestination, commitWorkspaceSwitch } from "../../storage-layout.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Get connection state. */
function getConnectionState({ app, response }) {
  const { workspaceRoot } = app;
  sendJson(response, 200, { settings: { workspaceRoot, source: "startup" }, businessReady: Boolean(app.communications && !app.businessFailure) });
  return true;
}

/** Reset data. */
async function resetData({ app, request, response }) {
  const {
    workspaceRoot,
    taskDeletionLocks,
    eventStreams,
    dataReset,
    storeOptions,
    subscribeDesktopNotifications,
    communicationFiles,
    startSchedulers,
    pluginUpdates
  } = app;
  const input = await readJson(request);
  if (input.confirmation !== "清除所有数据") throw new Error("请输入「清除所有数据」确认");
  await app.auth.reauthenticate(request, input.password);
  if (
    app.resettingData ||
    app.writeRequests !== 1 ||
    app.runtimeTestActive || runtimeUpdates.busy() ||
    pluginUpdates.status().running ||
    app.communications.isActive() ||
    taskDeletionLocks.size ||
    app.store.listRecoveryRunIds().some(hasActiveExecution)
  ) {
    sendJson(response, 409, { error: "仍有执行或保存操作，请停止后重试" });
    return true;
  }
  const workspaces = app.store.prepareDataReset();
  app.resettingData = true;
  try {
    await dataReset.begin(workspaces);
    app.resetCommitted = true;
    for (const stream of eventStreams) stream.end();
    eventStreams.clear();
    closeExecutionBudget(app.store);
    app.store.close();
    await dataReset.recover();
    app.store = createStore(storeOptions);
    subscribeDesktopNotifications(app.store);
    app.runFiles = communicationFiles();
    pluginUpdates.reset();
    app.communications = createCommunicationService(app.store, { root: join(workspaceRoot, "communications"), files: app.runFiles });
    startSchedulers();
    diagnostic("instance.reset_completed");
    app.resetCommitted = false;
    sendJson(response, 200, { ok: true, next: "/" });
  } catch (error) {
    if (app.resetCommitted) {
      diagnostic("instance.reset_incomplete", { error });
      sendJson(response, 503, { error: "清除尚未完成，请重启 Baton 后继续清除；正常使用已暂停。" });
    } else throw error;
  } finally {
    app.resettingData = app.resetCommitted;
  }
  return true;
}

/** Get navigation notifications. */
function getNavigationNotifications({ app, response }) {
  sendJson(response, 200, app.store.getNavigationNotifications());
  return true;
}

/** Get log files. */
function getLogFiles({ response }) {
  sendJson(response, 200, diagnostics().status());
  return true;
}

/** Get execution logs. */
function getExecutionLogs({ app, response, searchParams }) {
  sendJson(
    response,
    200,
    app.store.getExecutionLogs({
      source: searchParams.get("source") || "all",
      level: searchParams.get("level") || "all",
      before: searchParams.get("before"),
      limit: Number(searchParams.get("limit") || 100)
    })
  );
  return true;
}

/** Get storage usage. */
async function getStorageUsage({ app, response }) {
  const { storage } = app;
  if (app.updateRestartLease) {
    sendJson(response, 409, { error: "存储正在维护，请稍后刷新" });
    return true;
  }
  app.storageScan ??= storageWorker(storage, diagnostics().status()).finally(() => {
    app.storageScan = null;
  });
  sendJson(response, 200, await app.storageScan);
  return true;
}

/** Clean storage. */
async function cleanStorage({ app, body, response, context }) {
  const { storage, pluginUpdates, marketplace } = app;
  if (context.remote) {
    sendJson(response, 403, { error: "此操作仅可在 Mac 上进行" });
    return true;
  }
  const { target, olderThanDays } = cleanRequest(body);
  const blocked = app.store.storageCleanupBlock();
  if (
    blocked ||
    app.communications.isActive() ||
    app.writeRequests !== 1 ||
    app.updateRestartLease ||
    app.resettingData ||
    app.storageScan ||
    pluginUpdates.status().running ||
    app.runtimeTestActive || runtimeUpdates.busy() ||
    app.store.listRecoveryRunIds().some((id) => isRunExecuting(app.store, id) || hasActiveExecution(id))
  ) {
    sendJson(response, 409, { error: blocked || "仍有执行、统计或保存操作，请稍后清理" });
    return true;
  }
  app.updateRestartLease = { purpose: "storage-clean" };
  try {
    const log = diagnostics().status();
    if (target === "hidden-artifacts") {
      const ids = await storageWorker(storage, log, "hidden-ids");
      if (ids.length) app.store.markStorageContentPurged(ids);
    }
    const result = target === "database" ? app.store.compactStorageDatabases() : await storageWorker(storage, log, target, olderThanDays);
    sendJson(response, 200, result);
  } finally {
    if (target === "extensions") marketplace.invalidateLocations();
    app.updateRestartLease = null;
  }
  return true;
}

/** Get workspace settings. */
function getWorkspaceSettings({ app, response }) {
  const { workspaceRoot, storage, databasePath, runFilesRoot, runtimeConfigRoot, version } = app;
  sendJson(response, 200, {
    workspaceRoot,
    source: "startup",
    version,
    businessRoot: storage.dataRoot,
    databasePath,
    runFilesRoot,
    runtimeConfigRoot,
    configurationRoot: storage.controlRoot,
    configurationFile: join(storage.controlRoot, "configuration.json"),
    authenticationRoot: storage.controlRoot,
    logDirectory: diagnostics().status().directory
  });
  return true;
}

/** Save workspace settings. */
async function saveWorkspaceSettings({ app, body: input, response }) {
  const { workspaceRoot, storage, version, taskDeletionLocks, pluginUpdates } = app;
  if (process.env.BATON_WORKSPACE_DAEMON === "1") throw Error("独立部署请在停机后更换实例目录");
  if (
    app.updateRestartLease ||
    app.resettingData ||
    app.writeRequests !== 1 ||
    app.runtimeTestActive || runtimeUpdates.busy() ||
    taskDeletionLocks.size ||
    pluginUpdates.status().running ||
    app.communications.isActive() ||
    app.store.pendingCommunications().length ||
    app.store.listPatrolRunIds().length ||
    app.store.listRecoveryRunIds().some(hasActiveExecution)
  ) {
    sendJson(response, 409, { error: "仍有执行、排队任务或保存操作，请暂停执行并等待沟通结束后更换数据目录" });
    return true;
  }
  if (input.workspaceRoot !== workspaceRoot && input.clearTaskHistory !== true) throw new Error("请确认清除任务、运行历史和沟通会话后再切换工作目录");
  app.updateRestartLease = { id: randomUUID(), purpose: "storage", timer: null };
  try {
    const target = await validateStorageDestination({
      sourceRoot: storage.dataRoot,
      workspaceRoot: input.workspaceRoot,
      instance: process.env.BATON_INSTANCE_KIND || "desktop",
      configurationRoot: storage.controlRoot
    });
    if (target.unchanged) {
      app.updateRestartLease = null;
      sendJson(response, 200, { workspaceRoot: target.workspaceRoot, source: "startup", restarting: false, version });
      return true;
    }
    if (input.clearTaskHistory !== true) throw new Error("切换工作目录需要确认");
    await commitWorkspaceSwitch(storage.controlRoot, target, JSON.parse(process.env.BATON_RUNTIME_PREVIOUS_ROOTS || "[]"));
    const restart = () => process.send?.({ type: "baton-workspace-switch", workspaceRoot: target.workspaceRoot });
    if (response.destroyed) {
      restart();
      return true;
    }
    response.once("close", restart);
    sendJson(response, 200, { workspaceRoot: target.workspaceRoot, businessRoot: target.businessRoot, restarting: true, version });
    return true;
  } catch (error) {
    app.updateRestartLease = null;
    throw error;
  }
}

/** Get health. */
function getHealth({ app, response }) {
  const { instanceId } = app;
  sendJson(response, 200, { ok: true, service: "baton-control-plane", instanceId, time: new Date().toISOString() });
  return true;
}

export const connectionBootstrap = {
  routes: [{ method: "GET", path: "/api/bootstrap", query: "view=connection", handler: getConnectionState }]
};

export const resetRoutes = {
  routes: [{ method: "POST", path: "/api/settings/reset", handler: resetData }]
};

export const logRoutes = {
  routes: [
    { method: "GET", path: "/api/notifications", handler: getNavigationNotifications },
    { method: "GET", path: "/api/settings/log-files", handler: getLogFiles },
    { method: "GET", path: "/api/settings/execution-logs", handler: getExecutionLogs }
  ]
};

export const storageRoutes = {
  routes: [
    { method: "GET", path: "/api/settings/storage", contract: storage.usage, handler: getStorageUsage },
    { method: "POST", path: "/api/settings/storage/clean", contract: storage.clean, handler: cleanStorage },
    { method: "GET", path: "/api/settings/workspace", contract: storage.get, handler: getWorkspaceSettings },
    { method: "PUT", path: "/api/settings/workspace", contract: storage.update, handler: saveWorkspaceSettings }
  ]
};

export const healthRoutes = {
  routes: [{ method: "GET", path: "/api/health", handler: getHealth }]
};
