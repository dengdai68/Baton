import { edition } from "../client/desktop-edition.mjs";
import { runtimeUpdates, nativeCapabilities } from './runtime/updates.mjs';
// Start the loopback service, authenticate callers and assemble the shared HTTP control plane.
import { createAttention } from "./attention.mjs";
import { existsSync } from "node:fs";
import { networkInterfaces, hostname } from "node:os";
import { relayAccount } from "./relay-account.mjs";
import { workspaceIdentity } from "./workspace-identity.mjs";
import { provisionWorkspace, workspaceDisplayName, workspaceEnvironment, workspaceRelayUrl } from "./workspace-config.mjs";
import { publicErrorMessage, startWorkspace } from "./workspace-http.mjs";
import { DatabaseSync } from "node:sqlite";
import { closeExecutionBudget } from "./execution-budget.mjs";
import { createAutomationScheduler } from "./automation-scheduler.mjs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { diagnostic, diagnostics, installProcessDiagnostics } from "./diagnostics.mjs";
import { readFile, mkdir, chmod, rm } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createTaskPatrol } from "./task-patrol.mjs";
import { createStore, clearWorkspaceHistory } from "./store.mjs";
import { executeRun, isRunExecuting, pauseRun, resumeRun } from "./orchestrator.mjs";
import { createRunFiles } from "./run-files.mjs";
import { hasActiveExecution } from "./runtime/registry.mjs";
import { createAuth } from "./auth.mjs";
import { createRuntimeConfiguration } from "./runtime/configuration.mjs";
import { desktopServiceStoragePaths, prepareBusinessDatabase } from "./data-home.mjs";
import { createMarketplace } from "./runtime/marketplace.mjs";
import { runtimeInstalled } from "./runtime/cli-environment.mjs";
import { createCommunicationService } from "./communication.mjs";
import { createDataReset } from "./data-reset.mjs";
import { createPluginUpdates } from "./plugin-updates.mjs";
import { readStorageLocation, writeStorageLocation, storageDatabaseFiles, storageDatabasePath } from "./storage-layout.mjs";
import { RequestBodyTooLargeError, readJson, sendJson } from "./http/json.mjs";
import { routeApi } from "./http/routes.mjs";

/** Describe the local desktop for the signed-in account. */
function localAccountDevice() {
  const address = Object.values(networkInterfaces()).flat().find(ip => ip?.family === 'IPv4' && !ip.internal);
  return {id:'local', label:hostname(), scope:'desktop', lastAddress:address?.address || '127.0.0.1'};
}

const root = fileURLToPath(new URL("..", import.meta.url));
const webRoot = join(root, "web");
const clientRoot = join(root, "client");
const x6Bundle = join(root, "node_modules", "@antv", "x6", "dist", "x6.min.js");
const elkBundle = join(root, "node_modules", "elkjs", "lib", "elk.bundled.js");
const markedBundle = join(root, "node_modules", "marked", "lib", "marked.umd.js");
const domPurifyBundle = join(root, "node_modules", "dompurify", "dist", "purify.min.js");
const highlightStylesheet = join(root, "node_modules", "highlight.js", "styles", "github.min.css");
const candidateBootstrapToken = process.env.BATON_BOOTSTRAP_TOKEN;
delete process.env.BATON_BOOTSTRAP_TOKEN;
if (!candidateBootstrapToken || !process.send || process.env.BATON_DESKTOP_PORT !== "0") throw new Error("本机服务只能由 Baton 客户端启动；请运行 npm start 或打开应用。");
const bootstrapToken = candidateBootstrapToken;
const port = 0;
const host = "127.0.0.1";
const instanceId = randomUUID();
const storage = desktopServiceStoragePaths();
const databasePath = storage.databasePath;
// Request handlers and schedulers share live references across initialization, workspace switches and resets.
const app = {
  workspaceConfig: undefined, workspaceError: undefined, auth: undefined, store: null, businessFailure: null, runFiles: null, communications: null,
  runtimeTestActive: false, resettingData: false, resetCommitted: false, writeRequests: 0, updateRestartLease: null, storageScan: null,
  configurationPreview: null, extensionImportTail: Promise.resolve(),
};
let relayAccess, pushIdentity, attention, reminderCheck;
let relayUrl, relayConfigError, settingsEnv, settingsError;
try {
  settingsEnv = workspaceEnvironment(storage.controlRoot);
} catch (error) { settingsError = error.message; }
if (settingsError) relayConfigError = settingsError;
else {
  try { relayUrl = workspaceRelayUrl(storage.controlRoot, process.env, settingsEnv); }
  catch (error) { relayConfigError = error.message; }
}
/** Open the account Relay connector on first use. */
function accountRelay() {
  return relayAccess ??= relayAccount({root:storage.controlRoot, relayUrl, relayConfigError, account:()=>app.auth.administratorIdentity(),
    onDeviceRevoked:id=>notifications().unregister('relay',id),
    name:()=>workspaceDisplayName(app.workspaceConfig), api:gatewayApi, readJson, sendJson});
}
try { app.workspaceConfig = JSON.parse(await readFile(join(storage.controlRoot,'workspace-service.json'),'utf8')); }
catch(error){ if(error.code!=='ENOENT')throw error; }
if(app.workspaceConfig?.mode==='cloud' && process.env.BATON_WORKSPACE_DAEMON!=='1')throw Error('云端工作空间需要独立服务入口');
let instanceLock;
/** Acquire the exclusive lock for this workspace service. */
function lockWorkspace() {
  if(instanceLock)return;
  const lock=new DatabaseSync(join(storage.controlRoot,'workspace-service-lock.sqlite'));
  try { lock.exec('BEGIN EXCLUSIVE');instanceLock=lock; }
  catch(error){lock.close();throw error;}
}
installProcessDiagnostics("server", { instancePath: storage.authDatabasePath });
const runFilesRoot = storage.runFilesRoot;
const workspaceRoot = storage.workspaceRoot;
const runtimeConfigRoot = storage.runtimeConfigRoot;
// The default instance data root is private; explicit BATON_* override
// targets stay exactly as the operator configured them.
const usesDefaultRoot = [storage.databasePath, storage.authDatabasePath, storage.runFilesRoot, storage.runtimeConfigRoot, storage.workspaceRoot]
  .some(path => path === storage.dataRoot || path.startsWith(storage.dataRoot + sep));
const authOptions = { databasePath: storage.authDatabasePath, origins: [], bootstrapToken };
const dataReset = createDataReset({workspaceRoot,configurationRoot:storage.controlRoot,databasePath,protectedPaths:[root,diagnostics().status().directory]});
const storeOptions = { databasePath, workspaceRoot,workspaceRootAuthoritative:true, configurationDirectory:storage.controlRoot, runtimeInstalled,
  onAttentionWaitStart:wait=>notifications().beginWait(wait), onSaveDiagnostic: (record) => {
  if (record.outcome === "error" || record.elapsedMs >= 250) diagnostic("persistence.save", record);
}, onLoadDiagnostic: record => diagnostic('persistence.collection_loaded',record) };
let businessInitialization = null;
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const communicationFiles=()=>createRunFiles({root:runFilesRoot,communicationsRoot:join(workspaceRoot,'communications'),resolveCommunicationWorkspace:key=>app.store.getCommunicationWorkspace(key)});
let taskPatrol = null, automationScheduler = null;
const taskDeletionLocks = new Set();
const automationDeletionLocks = new Set();
const eventStreams = new Set();
const runtimeConfiguration = createRuntimeConfiguration(runtimeConfigRoot);
const marketplace = createMarketplace(runtimeConfigRoot, settingsEnv, settingsError);
const pluginUpdates=createPluginUpdates({getStore:()=>app.store,marketplace,canRun:()=>!app.resettingData && !app.updateRestartLease && !app.store.configurationBlocked()});
const runExecutionOptions = { runFilesRoot, resolveGitCredential: (url) => runtimeConfiguration.resolveGitCredential(url) };
// Read the current gateway authority on every delivery, including retries.
function deviceValid(source,id) {
  if (!app.auth.administratorIdentity() || app.workspaceConfig?.mode === 'cloud') return false;
  if (source === 'relay') return accountRelay().pushDeviceValid(id);
  if (source !== 'direct' || app.workspaceConfig?.mode !== 'local') return false;
  pushIdentity ??= workspaceIdentity(storage.controlRoot,'local',app.auth);
  return pushIdentity.pushDeviceValid(id);
}
// Open notification state independently of business history.
function notifications() {
  return attention ??= createAttention({root:storage.controlRoot,credentialsRoot:storage.credentialsRoot,
    installationId:()=>app.store.getInstallationId(),deviceValid,diagnostic,
    desktop(notice) {
      if (process.connected) process.send({type:'baton-notification',notice},error=>{if(error)diagnostic('desktop.notification_send_failed',{error});});
    }});
}
/** Deliver notifications only from the current Store. */
function subscribeDesktopNotifications(current) {
  current.subscribeNotifications(notice=>{
    if (app.store === current && !app.resettingData) notifications().publish(notice);
  });
}
// Run once on startup, then every five minutes. A slow check never overlaps its successor.
function checkAttention() {
  if (reminderCheck || app.resettingData) return;
  if (!app.store && !existsSync(join(storage.controlRoot,'notifications.sqlite'))) return;
  const current = app.store;
  reminderCheck = notifications().check(current?.attentionWaits() || [], Boolean(current),()=>current === app.store && !app.resettingData)
    .catch(() => diagnostic('attention.check_failed')).finally(() => { reminderCheck = null; });
}
// Queue a conversation only while the instance accepts new work.
const wakeCommunication = (id) => setImmediate(() => {
  if (!app.resettingData && !app.updateRestartLease && !app.store.configurationBlocked()) {
    app.communications.kick(id).catch(error => diagnostic("communication.dispatch_error", { conversationId: id, error }));
  }
});

// Authentication and the owned-service handshake never open the business DB.
// The first business request or ten-second background tick initializes it once.
function ensureBusiness() {
  if (businessInitialization) return businessInitialization;
  businessInitialization = (async () => {
    const started = performance.now();
    let phase = 'workspace', phaseStarted = started;
    // Record a phase that took over 10 s once it ends (a timer cannot fire while the
    // store opens synchronously), e.g. an external volume waiting for macOS to grant
    // the app file access; "business.starting" already names a phase that never ends.
    const enter = next => {
      const elapsedMs = Math.round(performance.now() - phaseStarted);
      if (elapsedMs > 10000) diagnostic('business.slow', { phase, elapsedMs });
      phase = next; phaseStarted = performance.now();
    };
    try {
      diagnostic('business.starting', { phase });
      if (usesDefaultRoot) { await mkdir(storage.dataRoot, { recursive: true, mode: 0o700 }); await chmod(storage.dataRoot, 0o700); }
      if(app.workspaceConfig)lockWorkspace();
      enter('reset_recovery'); await dataReset.recover();
      enter('store'); diagnostic('business.starting', { phase });
      await prepareBusinessDatabase(storage);
      const location = await readStorageLocation(storage.controlRoot, {version:1,workspaceRoot});
      if (location.pendingHistoryReset) {
        if (location.workspaceRoot !== workspaceRoot || databasePath !== storageDatabasePath(storage.controlRoot)) throw new Error('工作目录切换记录与当前实例不匹配');
        clearWorkspaceHistory(databasePath, storage.controlRoot);
        for (const path of storageDatabaseFiles(databasePath).filter(path => path.startsWith(databasePath+'.history.sqlite'))) {
          await rm(path, {force:true});
        }
        const {pendingHistoryReset, ...completed} = location;
        await writeStorageLocation(storage.controlRoot, completed);
      }
      app.store = createStore(storeOptions); subscribeDesktopNotifications(app.store); app.runFiles = communicationFiles();
      nativeCapabilities.warm();
      enter('deletion_recovery');
      try {
        const recovery = await app.runFiles.recoverStagedTaskDeletions(runId => app.store.hasRun(runId));
        if (recovery.failed) diagnostic('business.deletion_recovery_incomplete', { failed: recovery.failed });
      } catch (error) { diagnostic('business.deletion_recovery_failed', { error }); }
      enter('execution_recovery');
      app.communications = createCommunicationService(app.store, { root: join(workspaceRoot, 'communications'), files: app.runFiles });
      app.communications.recover();
      for (const runId of app.store.listRecoveryRunIds()) {
        const plan = app.store.getRunRecoveryPlan(runId);
        if (plan.interruptedTraceIds.length || plan.recoveredDispatchIds.length) app.store.recoverInterruptedRun(runId);
        if (app.store.getRunRecoveryPlan(runId).shouldExecute) void executeRun(app.store, runId, runExecutionOptions).catch(error => diagnostic('task.recovery_error', { error, runId }));
      }
      startSchedulers();
      setImmediate(checkAttention);
      void app.communications.poll().catch(error => diagnostic('communication.recovery_error', { error }));
      enter('ready');
      diagnostic('business.ready', { elapsedMs: performance.now() - started });
      return app.store;
    } catch (error) {
      app.businessFailure = error;
      diagnostic('business.start_failed', { phase, elapsedMs: performance.now() - started, error });
      throw error;
    }
  })();
  return businessInitialization;
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

Object.assign(app, {
  workspaceRoot, storage, databasePath, runFilesRoot, runtimeConfigRoot, version, instanceId,
  taskDeletionLocks, automationDeletionLocks, eventStreams, dataReset, storeOptions,
  subscribeDesktopNotifications, communicationFiles, startSchedulers, pluginUpdates, runExecutionOptions,
  runtimeConfiguration, marketplace, notifications, localAccountDevice, accountRelay, lockWorkspace, listenWorkspace, wakeCommunication
});

/** Serve renderer assets and the authenticated HTML shell. */
async function serveStatic(response, pathname, remote = false) {
  async function presented(content, extension) {
    if (extension !== ".html") return content;
    const css = (await Promise.all(["web/tokens.css", "apps/electron/compact.css"].map(path => readFile(join(root, path), "utf8")))).join("\n");
    const workspaceMeta = remote ? '<meta name="baton-remote-workspace" content="true">' : '';
    return content.toString("utf8").replace("</head>", () => `${workspaceMeta}<style id="baton-desktop-style">${css}</style></head>`);
  }
  const bundles = { "/vendor/marked.js": markedBundle, "/vendor/dompurify.js": domPurifyBundle, "/vendor/highlight.css": highlightStylesheet, "/vendor/x6.js": x6Bundle, "/vendor/elk.js": elkBundle };
  if (bundles[pathname]) {
    try {
      const content = await readFile(bundles[pathname]);
      response.writeHead(200, { "Content-Type": contentTypes[extname(bundles[pathname])] || "application/octet-stream", "Cache-Control": "public, max-age=31536000, immutable" });
      response.end(content);
    } catch { sendJson(response, 503, { error: "local_visual_runtime_unavailable" }); }
    return;
  }
  const clientModule = pathname.startsWith("/client/");
  const staticRoot = clientModule ? clientRoot : webRoot;
  const requested = clientModule ? pathname.slice("/client".length) : pathname === "/login" ? "/login.html" : pathname === "/setup" ? "/setup.html" : pathname === "/" ? "/index.html" : pathname;
  const safePath = normalize(join(staticRoot, requested));
  if (!(safePath === staticRoot || safePath.startsWith(`${staticRoot}/`))) {
    sendJson(response, 403, { error: "forbidden" });
    return;
  }
  try {
    const content = await readFile(safePath);
    const body = await presented(content, extname(safePath));
    response.writeHead(200, { "Content-Type": contentTypes[extname(safePath)] || "application/octet-stream", "Cache-Control": "no-store" });
    response.end(body);
  } catch {
    if (clientModule) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    const fallback = await readFile(join(webRoot, "index.html"));
    const body = await presented(fallback, ".html");
    response.writeHead(200, { "Content-Type": contentTypes[".html"], "Cache-Control": "no-store" });
    response.end(body);
  }
}

// Requests at or above this duration are logged so UI lag can be traced to a
// route and its response size (docs/28). BATON_SLOW_REQUEST_MS may set 0–60000.
const DEFAULT_SLOW_REQUEST_MS = 500, MAX_SLOW_REQUEST_MS = 60000;
const slowRequestMs = (() => {
  const configured = process.env.BATON_SLOW_REQUEST_MS;
  if (configured === undefined || configured === "") return DEFAULT_SLOW_REQUEST_MS;
  const value = Number(configured);
  if (Number.isInteger(value) && value >= 0 && value <= MAX_SLOW_REQUEST_MS) return value;
  diagnostic("http.slow_request_threshold_invalid", { configured, thresholdMs: DEFAULT_SLOW_REQUEST_MS });
  return DEFAULT_SLOW_REQUEST_MS;
})();

/** Log one slow request: route, query parameter names (never values), status, time and bytes sent. */
function reportSlowRequest(request, response, elapsedMs, sentBefore, remote) {
  if (elapsedMs < slowRequestMs) return;
  const [pathname, query = ""] = (request.url || "").split("?");
  const sent = request.socket?.bytesWritten;
  diagnostic("http.request_slow", {
    method: request.method, pathname, queryKeys: [...new Set(new URLSearchParams(query).keys())], status: response.statusCode,
    elapsedMs, ...(Number.isFinite(sent) && Number.isFinite(sentBefore) ? { responseBytes: sent - sentBefore } : {}), remote, thresholdMs: slowRequestMs,
  });
}

/** Count writes, refuse work during restart/reset and map failures to the shared HTTP error shape. */
async function accountRequest(request, response, handle, { remote = false } = {}) {
  const write = !["GET", "HEAD"].includes(request.method);
  if (write && app.updateRestartLease?.purpose === 'storage-clean') { sendJson(response,409,{error:'存储正在维护，请稍后重试'}); return; }
  if (write && app.updateRestartLease) { sendJson(response, 503, { error: "应用正在准备重启更新，请稍后重试" }); return; }
  if (app.resettingData) { sendJson(response, 503, { error: "正在清除数据，请稍后重试" }); return; }
  if (write) ++app.writeRequests;
  // Event streams return once subscribed, so only the request's own work is timed.
  const started = performance.now(), sentBefore = request.socket?.bytesWritten;
  try { await handle(); }
  catch (error) {
    diagnostic("http.request_failed", { method: request.method, pathname: (request.url || "").split("?")[0], error });
    // Requests from paired devices get only user-facing messages; details stay in the local log.
    const status = error.committed ? 503 : error.code === "CLIENT_REQUEST_CONFLICT" ? 409 : error instanceof RequestBodyTooLargeError ? 413 : 400;
    sendJson(response, status, { error: (remote ? publicErrorMessage(error) : error.message) || "请求处理失败" });
  } finally {
    if (write) --app.writeRequests;
    reportSlowRequest(request, response, Math.round(performance.now() - started), sentBefore, remote);
  }
}

/** Route an already authenticated request; business routes first wait for a ready Store. */
async function serveApi(request, response, url, context = {}) {
  const connectionRead = request.method === 'GET' && url.pathname === '/api/bootstrap' && url.searchParams.get('view') === 'connection';
  const configurationRead = request.method === 'GET' && [
    '/api/settings/storage','/api/settings/workspace','/api/settings/log-files','/api/runtime/git-credentials',
    '/api/runtime/marketplace','/api/runtime/mcp-marketplace','/api/runtime/marketplace/updates'
  ].includes(url.pathname);
  const notificationConfig = url.pathname === '/api/devices/current/push' || url.pathname === '/api/settings/notifications';
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/health' && !connectionRead && !configurationRead && !notificationConfig) {
    try { await ensureBusiness(); }
    catch (error) { sendJson(response, 503, { error: context.remote ? "业务数据未就绪" : `业务数据未就绪：${error.message}` }); return true; }
    if(app.store.configurationBlocked()){sendJson(response,503,{error:'配置发布尚未完成，请修复配置目录后重启恢复；不要重复提交'});return true;}
  }
  return routeApi({app, request, response, pathname:url.pathname, searchParams:url.searchParams, context});
}

const server = createServer(async (request, response) => {
  if (!app.auth) { sendJson(response, 503, { error: "服务正在启动" }); return; }
  await accountRequest(request, response, async () => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (await app.auth.guard(request, response, url)) return;
    if (await serveApi(request, response, url)) return;
    if (url.pathname.startsWith("/api/")) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }
    await serveStatic(response, url.pathname);
  });
});

// The workspace gateway authenticates devices itself, then reuses the exact
// desktop API (same routes, accounting and errors) for the routes it allows.
function gatewayApi(request, response, url, context) {
  return accountRequest(request, response, async () => {
    if (!(await serveApi(request, response, url, context))) sendJson(response, 404, { error: "not_found" });
  }, { remote: true });
}

/** Bind the device gateway to the shared authenticated API. */
function listenWorkspace() {
  return startWorkspace({config:app.workspaceConfig,root:storage.controlRoot,ensureBusiness,readJson,sendJson,api:gatewayApi,
      administrator:app.auth, onDeviceRevoked:id=>notifications().unregister('direct',id), desktopAssets:(response, path) => serveStatic(response, path, true),
      isReady:()=>!app.resettingData && !app.businessFailure && (app.workspaceConfig.mode !== "local" || app.auth.configured()),
      hostDevice:()=>app.auth.hasSession() ? [localAccountDevice()] : [],
      execute:runId=>{void executeRun(app.store,runId,runExecutionOptions).catch(error=>diagnostic('workspace.execute_failed',{error,runId}));},
      wake:wakeCommunication,pause:id=>pauseRun(app.store,id,'用户暂停'),resume:id=>resumeRun(app.store,id),
      canWrite:()=>!app.updateRestartLease && !app.resettingData});
}

nativeCapabilities.restore(storage.controlRoot, provider =>
  app.store?.listRuntimeProfiles().some(profile => profile.provider === provider && profile.enabled));
await runtimeUpdates.restore(storage.controlRoot);
server.listen(port, host, async () => {
  server.once('close',runtimeUpdates.schedule(runtimeInstalled));
  const listeningPort = server.address().port;
  authOptions.origins = [`http://127.0.0.1:${listeningPort}`];
  app.auth = createAuth(authOptions);
  if (existsSync(join(storage.controlRoot,'notifications.sqlite'))) setImmediate(checkAttention);
  if (relayUrl && app.workspaceConfig?.mode !== 'cloud') accountRelay();
  if (!app.workspaceConfig && process.env.BATON_AUTO_WORKSPACE === '1') {
    const address = Object.values(networkInterfaces()).flat().find(ip => ip?.family === 'IPv4' && !ip.internal)?.address;
    try {
      app.workspaceConfig = provisionWorkspace(storage.controlRoot,{mode:'local',origin:'http://'+(address || hostname()) + ':' + edition.port,port:edition.port,bind:'0.0.0.0'});
    } catch (error) { app.workspaceError=error.message; diagnostic('workspace.provision_failed',{error}); }
  }
  if(app.workspaceConfig) {
    const daemon=process.env.BATON_WORKSPACE_DAEMON==='1';
    try {
      lockWorkspace();
      await listenWorkspace();
      // A standalone workspace fails fast on unreadable business data. The desktop
      // opens it on the first API request, as without phone connection: its host
      // allows 30 s for "baton-ready" plus a 1.5 s health check, and a large or
      // networked database can take longer to open (gateway routes wait for it).
      if(daemon) await ensureBusiness();
      console.log('Workspace online '+app.workspaceConfig.origin);
    } catch(error) {
      if(daemon || !instanceLock)throw error;
      app.workspaceError=error.message;
      diagnostic('workspace.start_failed',{error});
    }
  }
  console.log(`Baton is running at http://${host}:${listeningPort}`);
  process.send({ type: "baton-ready", port: listeningPort, instanceId });
});

server.on('close',()=>pluginUpdates.stop());
process.once('disconnect',()=>process.kill(process.pid,'SIGTERM'));
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{
  if (app.store) closeExecutionBudget(app.store);
  // Abort owned Git work before preserving the service's exit semantics.
  const finish=()=>process.exit(signal==='SIGINT'?130:143);
  setTimeout(finish,3000).unref();
  void pluginUpdates.stop().finally(finish);
});
// Only the owning parent can reserve an idle restart. Reserve synchronously,
// before acknowledging it, so no new HTTP write or scheduler can slip through.
process.on('message', async message => {
  if (!message || !/^[a-f0-9-]{36}$/.test(message.id || '')) return;
  if (message.type === 'baton-update-release' && app.updateRestartLease?.id === message.id) {
    clearTimeout(app.updateRestartLease.timer); app.updateRestartLease = null;
    process.send?.({type:'baton-update-released',id:message.id}); return;
  }
  if (message.type !== 'baton-update-prepare') return;
  try { await ensureBusiness(); }
  catch { process.send?.({ type: 'baton-update-readiness', id: message.id, ready: false }); return; }
  // An explicit update may interrupt a task. Keep non-task operations protected.
  const busy = Boolean(app.updateRestartLease || app.resettingData || app.writeRequests || app.runtimeTestActive || runtimeUpdates.busy() || taskDeletionLocks.size
    || pluginUpdates.status().running || app.communications.isActive());
  if (!busy) {
    const timer = setTimeout(() => { app.updateRestartLease = null; }, 30000); timer.unref();
    app.updateRestartLease = { id: message.id, timer };
  }
  process.send?.({ type: 'baton-update-readiness', id: message.id, ready: !busy });
});
const backgroundBootstrap = setInterval(() => {
  if (!businessInitialization && app.auth?.configured()) void ensureBusiness().catch(() => {});
}, 10000);
backgroundBootstrap.unref();
const attentionTimer = setInterval(checkAttention,300000);
attentionTimer.unref();
const communicationPoll = setInterval(() => {
  if (app.communications && !app.businessFailure && !app.resettingData && !app.updateRestartLease && !app.store.configurationBlocked()) {
    app.communications.poll().catch(error => diagnostic("communication.poll_error", { error }));
  }
}, 15000);
communicationPoll.unref();
/** Start patrol and automation scheduling against the current Store. */
function startSchedulers() {
  taskPatrol?.stop(); automationScheduler?.stop();
  taskPatrol = createTaskPatrol({
    store: app.store, execute: runId => executeRun(app.store, runId, runExecutionOptions),
    isExecuting: runId => isRunExecuting(app.store, runId) || hasActiveExecution(runId),
    blocked: () => app.resettingData || Boolean(app.updateRestartLease) || app.store.configurationBlocked(),
    onError: (error, runId) => diagnostic('task.patrol_failed', { error, runId })
  });
  automationScheduler = createAutomationScheduler({
    getStore: () => app.store, execute: (current, runId) => executeRun(current, runId, runExecutionOptions),
    blocked: () => app.resettingData || Boolean(app.updateRestartLease) || app.store.configurationBlocked(),
    onError: (error, runId) => diagnostic('automation.scheduler_failed', { error, runId })
  });
  taskPatrol.start(); automationScheduler.start();
}
server.on('close', () => {
  clearInterval(attentionTimer); attention?.close(); pushIdentity?.close();
  clearInterval(backgroundBootstrap); clearInterval(communicationPoll); taskPatrol?.stop(); automationScheduler?.stop();
});
