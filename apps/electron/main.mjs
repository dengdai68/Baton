import { edition } from "../../client/desktop-edition.mjs";
import { $t, $tm, setLocale, resolveLocale, normalizeLanguage, currentLocale } from "../../client/i18n.mjs";
import { createDesktopNotifications } from './notifications.mjs';
import { app, autoUpdater, BrowserWindow, Menu, Tray, nativeImage, nativeTheme, shell, session, screen, ipcMain, clipboard, net, Notification } from "electron";
import { get as getHttp } from 'node:http';
import { get as getHttps } from 'node:https';
import { workspaceOrigin } from '../../server/workspace-config.mjs';
import { readWorkspaceChoices, selectWorkspace } from './preferences.mjs';
import { fork, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join, dirname, isAbsolute } from "node:path";
import { userInfo, homedir, hostname } from "node:os";
import { lstat, mkdir, rename, unlink, writeFile, readFile, realpath, mkdtemp } from "node:fs/promises";
import { mkdirSync, rmSync, readFileSync, existsSync } from "node:fs";
import { randomBytes, X509Certificate } from "node:crypto";
import { allowsConsolePermission, isConsoleURL, isExternalURL, isSettingsSender, isPreferencesSender, isWorkspaceSender, isWorkspaceSettingsPath, isCliSender, isUpdateSender, health, initialRoute } from "./policy.mjs";
import { desktopBrowserPaths, desktopControlPlaneEnvironment, desktopStoragePaths, legacyDesktopDataRoot, resolveDesktopDataRoot,defaultDesktopLocation } from "./runtime-paths.mjs";
import {configDirs,readStorageLocation,writeStorageLocation} from '../../server/storage-layout.mjs';
import { diagnostic, diagnostics, installProcessDiagnostics } from "../../server/diagnostics.mjs";
import { legacyDataRequiresMigration, migrationGuidance } from "../../server/data-home.mjs";
import { createInterface } from "node:readline";
import { readSearchShortcuts, saveSearchShortcuts, defaultSearchShortcuts, searchShortcutChoices, closeModes, normalizeAppearance, readAppearance, readCloseMode, saveAppearance, saveCloseMode, readLanguage, saveLanguage, readUpdateChannel, saveUpdateChannel, readUpdatePreferences, saveAutomaticUpdates, saveIgnoredUpdate, readResidentService, saveResidentService } from "./preferences.mjs";
import { buildIdentity, canonicalPath, createDaemonService, daemonLabel, daemonRequest, daemonSubscribe, waitForDaemon } from "./daemon-service.mjs";
import { loadLoginShellEnvironment } from "./login-shell-env.mjs";
import { confirmCliInstallation } from "./cli-confirmation.mjs";
import { createCliInstallation } from "./cli-installation.mjs";
import { showAppDialog } from "./app-dialog.mjs";
import { createApplicationUpdates, fetchLatestRelease, fetchReleases, downloadReleaseInstaller } from "./updates.mjs";
import {migrateDesktopConfiguration} from './configuration-root-migration.mjs';

// Shared dialog context: every app-styled dialog gets the screen work area so
// it can size to its content without ever clipping (no parent-ratio cap).
function workAreaHeight() {
  const display = window && !window.isDestroyed() ? screen.getDisplayMatching(window.getBounds()) : screen.getPrimaryDisplay();
  return display.workAreaSize.height;
}
// Native windows paint the saved appearance before their content loads.
const appearanceBackground = () => nativeTheme.shouldUseDarkColors ? "#111215" : "#ffffff";
const appDialog = (options) => showAppDialog({ BrowserWindow, workAreaHeight, backgroundColor: appearanceBackground(), ...options });

const sourceRoot = fileURLToPath(new URL("../../", import.meta.url));
let window, child, tray, childBootstrapToken = null, controlOrigin = null, childInstanceId = null, connecting = false, quitting = false, closeMode = null, savingCloseMode = false, closingPrompt = false, appearance = "light";
let shellEnvironment;
// Resident mode: launchd runs the service (apps/electron/daemon.mjs) and it keeps
// running when the app quits; otherwise the app owns it as a child process.
let resident = false, daemon = null, daemonEvents = null, residentUpgradeTimer = null;
const managedService = process.platform === "darwin";
let savingService = false;
const daemonSocket = () => join(controlRoot, "daemon.sock");
/** Packaged editions each have a resident service for their standard data root. */
// Compared canonically: the root is resolved with realpath only once it exists (and may be a symlink).
const standardInstance = () => app.isPackaged && canonicalPath(controlRoot) === canonicalPath(join(userInfo().homedir, edition.configDir));
function residentDaemon() {
  // One launchd agent per configuration root; any non-standard root gets its own label.
  const root = app.isPackaged ? app.getAppPath() : sourceRoot;
  return createDaemonService({ label: daemonLabel(controlRoot, standardInstance()), program: process.execPath, script: join(root, "apps/electron/daemon.mjs"), controlRoot: canonicalPath(controlRoot), instance: app.isPackaged ? "desktop" : "desktop-dev", dev: !app.isPackaged });
}
let installingCli = false;
// Host chrome (menus, tray, native dialogs) follows the renderer language.
let language = "system";
function systemLanguages() {
  if (process.env.BATON_LOCALE) return [process.env.BATON_LOCALE];
  try { return app.getPreferredSystemLanguages(); } catch { return [app.getLocale()]; }
}
// The parsed catalog is also handed to each console page by the preload (see desktop:locale:get).
let localeMessages = null;
function applyLanguage() {
  const locale = resolveLocale(language, systemLanguages());
  localeMessages = null;
  if (locale === "zh-CN") return setLocale(locale);
  try { localeMessages = JSON.parse(readFileSync(fileURLToPath(new URL(`../../client/locales/${locale}.json`, import.meta.url)), "utf8")); return setLocale(locale, localeMessages); }
  catch (error) { localeMessages = null; diagnostic("desktop.locale_catalog_failed", { locale, error }); return setLocale("zh-CN"); }
}
let applicationUpdates = null, restartReservation = null;
const shellEnvironmentAbort = new AbortController();
const desktopNotifications=createDesktopNotifications({
  Notification,
  authorized:async()=>{
    if(quitting||!controlOrigin||!window||window.isDestroyed())return false;
    const origin=controlOrigin;
    const response=await session.defaultSession.fetch(origin+'/api/auth/session',{credentials:'include',redirect:'error',signal:AbortSignal.timeout(5000)});
    return response.ok && origin===controlOrigin && !quitting;
  },
  openTarget:async route=>{
    if(!controlOrigin||quitting||!window||window.isDestroyed())return;
    const origin=controlOrigin,instance=childInstanceId;
    if(window.webContents.getURL()===origin+route){showWindow();return;}
    // A notification click never silently discards an in-progress form.
    if(isConsoleURL(window.webContents.getURL(),controlOrigin)) {
      const open=await window.webContents.executeJavaScript('Boolean(document.querySelector("dialog[open] form"))');
      if(open){showWindow();const choice=await appDialog({parent:window,kind:'question',title:$t("打开通知"),message:$t("当前有未关闭的编辑窗口，前往通知对应页面？"),buttons:[$t("保留编辑"),$t("前往")],defaultIndex:0,cancelIndex:0});if(choice!==1)return;}
    }
    if(origin!==controlOrigin||instance!==childInstanceId||quitting)return;
    showWindow();await window.loadURL(origin+route);
  },
  onFallback:notice=>{
    if (!window || window.isDestroyed() || !isConsoleURL(window.webContents.getURL(),controlOrigin)) return;
    if (!window.isFocused()) app.dock?.bounce('informational');
    window.webContents.send('desktop:notice:fallback',notice);
  },
  onDiagnostic:(event,fields)=>diagnostic('desktop.notification_'+event,fields)
});
app.setName(edition.name);
let controlRoot=resolveDesktopDataRoot({ packaged: app.isPackaged, env: process.env });
let configurationMigration,configurationMigrationError;
try { if(app.isPackaged){if(!edition.bate)configurationMigration=await migrateDesktopConfiguration();try{controlRoot=await realpath(controlRoot);}catch(error){if(error.code!=='ENOENT')throw error;}} }
catch(error) { configurationMigrationError=error; }
let storage = desktopStoragePaths(controlRoot,{controlRoot,instance:app.isPackaged?'desktop':'desktop-dev'});
const previousUserData = app.getPath('userData');
// Set before the single-instance lock and before any Electron session exists.
if(!configurationMigrationError)for(const [name,path] of Object.entries(desktopBrowserPaths(controlRoot))) { mkdirSync(path,{recursive:true,mode:0o700}); app.setPath(name,path); }
const endpointFile = join(controlRoot, "desktop-endpoint.json");
const cliSessionFile = join(controlRoot, "desktop-cli-session.json");
let cliSessionSync = Promise.resolve(), publishedCliParent = null;
let searchShortcuts = defaultSearchShortcuts;
const preferencesFile = join(controlRoot, "desktop-preferences.json");
installProcessDiagnostics("desktop", { instancePath: storage.BATON_AUTH_DB_PATH });
if(configurationMigration?.migrated)diagnostic('desktop.configuration_migrated',{from:configurationMigration.previousRoot,to:controlRoot,entries:configurationMigration.entries});
if(configurationMigrationError){
  diagnostic('desktop.configuration_migration_failed',{error:configurationMigrationError});
  // The shared notice has an ephemeral partition; a failed cutover must never
  // open the persistent browser profile, authentication or an empty instance.
  app.whenReady().then(async()=>{
    applyLanguage();
    const errorProfile=await mkdtemp(join(app.getPath('temp'),'baton-configuration-error-'));
    for(const [name,path]of Object.entries(desktopBrowserPaths(errorProfile))){mkdirSync(path,{recursive:true,mode:0o700});app.setPath(name,path);}
    app.once('quit',()=>{try{rmSync(errorProfile,{recursive:true,force:true});}catch(error){diagnostic('desktop.configuration_notice_cleanup_failed',{error});}});
    await appDialog({kind:'error',title:$t("配置目录迁移未完成"),message:$t("现有配置已保留，客户端未按空实例启动。"),detail:$tm(configurationMigrationError.message),buttons:[$t("退出")],cancelIndex:0});app.quit();
  }).catch(error=>{diagnostic('desktop.configuration_notice_failed',{error});app.quit();});
}
else if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.whenReady().then(start).catch(async error => {
    diagnostic("desktop.start_failed", { error });
    // Documented last resort: if even the app-styled error window cannot be
    // created (process-level failure), exit with the diagnostic log only.
    try { await appDialog({ kind: "error", title: $t("Baton 启动失败"), message: $t("桌面客户端启动失败。"), detail: $t("日志：{0}", [diagnostics().status().filePath]), buttons: [$t("退出")], cancelIndex: 0 }); }
    catch (dialogError) { diagnostic("desktop.start_dialog_failed", { error: dialogError }); }
    app.quit();
  });
}

async function startControlPlane() {
  if (child) throw new Error($t("后台仍在启动或退出，请稍后重试。"));
  shellEnvironment ||= loadLoginShellEnvironment({ signal: shellEnvironmentAbort.signal, onDiagnostic: fields => diagnostic("desktop.shell_environment", fields) });
  const inherited = await shellEnvironment;
  if (quitting) return;
  const root = app.isPackaged ? app.getAppPath() : sourceRoot;
  if (quitting) return;
  const bootstrapToken = randomBytes(32).toString("hex");
  const environment = desktopControlPlaneEnvironment({ environment: inherited, storage, electronExecutable: process.execPath, bootstrapToken });
  childBootstrapToken = bootstrapToken;
  child = fork(join(root, "server/index.mjs"), [], {
    cwd: controlRoot, env: { ...environment, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe", "ipc"]
  });
  const owned = child;
  owned.on('message',message=>{
    if(owned!==child)return;
    if(message?.type==='baton-notification') { void desktopNotifications.receive(message.notice,()=>owned===child&&!quitting);return; }
    if(message?.type!=='baton-workspace-switch'||typeof message.workspaceRoot!=='string')return;
    void changeStorageRoot(message.workspaceRoot).catch(error=>diagnostic('desktop.storage_restart_failed',{error}));
  });
  for (const stream of ["stdout", "stderr"]) createInterface({ input: owned[stream] }).on("line", text => diagnostic(`desktop.server_${stream}`, { text, childPid: owned.pid }));
  owned.once("exit", (code, signal) => { diagnostic("desktop.server_exit", { code, signal }); if (child === owned) { desktopNotifications.clear(); child = null; childBootstrapToken = null; controlOrigin = null; childInstanceId = null; } });
  owned.once("error", error => { diagnostic("desktop.server_error", { error }); if (child === owned) { desktopNotifications.clear(); child = null; childBootstrapToken = null; controlOrigin = null; childInstanceId = null; } });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error($t("本地后台启动超时，请检查服务日志。"))), 30000);
    const onMessage = message => { if (message?.type === "baton-ready") finish(null, message); };
    const onExit = () => finish(new Error($t("本地后台启动失败，请检查服务日志。")));
    const finish = (error, message) => { clearTimeout(timer); owned.off("message", onMessage); owned.off("exit", onExit); error ? reject(error) : resolve(message); };
    owned.on("message", onMessage); owned.once("exit", onExit);
  }).catch(error => { owned.kill(); throw error; });
  if (!Number.isInteger(ready.port) || ready.port < 1 || ready.port > 65535 || typeof ready.instanceId !== "string") { owned.kill(); throw new Error($t("本地后台返回了无效连接信息。")); }
  controlOrigin = `http://127.0.0.1:${ready.port}`;
  childInstanceId = ready.instanceId;
  if (!await health(controlOrigin, childInstanceId)) { owned.kill(); throw new Error($t("本地后台身份校验失败。")); }
  try {
    const existing = await lstat(endpointFile).catch(error => { if (error.code === "ENOENT") return null; throw error; });
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error($t("桌面连接文件不是常规文件"));
    const temporary = `${endpointFile}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ origin: controlOrigin, instanceId: childInstanceId }), { flag: "wx", mode: 0o600 });
      await rename(temporary, endpointFile);
    } finally { await unlink(temporary).catch(() => {}); }
  } catch (error) { owned.kill(); throw new Error($t("无法安全保存桌面连接信息：{0}", [error.message])); }
}

/** Build identity of this app; the resident service reports the one it runs. */
const appVersion = () => app.isPackaged ? app.getVersion() : JSON.parse(readFileSync(join(sourceRoot,"package.json"),"utf8")).version;
const currentBuild = () => buildIdentity(process.execPath, appVersion());
/** Page to return to after reconnecting (same service origin only). */
function currentRoute() {
  try { const url = new URL(window?.webContents.getURL() || ""); return url.origin === controlOrigin ? url.pathname + url.search + url.hash : null; }
  catch { return null; }
}
/** Resident mode: make sure the launchd agent runs this build, then use its service. */
async function connectResidentService() {
  const running = (await daemon.state()).running;
  const redefine = await daemon.definitionChanged();
  // A running agent is replaced only once the restart lease is available (upgradeResidentService); otherwise install or start it.
  if (!running || !redefine) await daemon.ensure(resident);
  let status = await waitForDaemon(daemonSocket(), { timeoutMs: 300000 });
  // Local reinstalls keep the version number, so compare the build identity.
  if ((running && redefine) || status.build !== currentBuild()) status = await upgradeResidentService(status, { redefine: running && redefine }) ?? status;
  controlOrigin = status.origin; childInstanceId = status.instanceId; childBootstrapToken = status.bootstrapToken;
  if (!await health(controlOrigin, childInstanceId)) { controlOrigin = null; childInstanceId = null; throw new Error($t("本地后台身份校验失败。")); }
  watchResidentService();
}
/**
 * The resident service runs an older build or definition (app updated or moved): restart
 * it on this build once the restart lease is available. Returns the new status, or null while it is busy (the
 * running service keeps serving and another attempt is scheduled).
 */
async function upgradeResidentService(status, { redefine = false } = {}) {
  clearTimeout(residentUpgradeTimer); residentUpgradeTimer = null;
  const lease = await daemonRequest(daemonSocket(), { type: "update-prepare" }).catch(() => ({ ok: false }));
  if (!lease.ok) {
    diagnostic("desktop.daemon_upgrade_deferred", { running: status.build ?? status.version, app: currentBuild() });
    // Busy: keep serving; try again later while other protected operations finish.
    residentUpgradeTimer = setTimeout(() => void retryResidentUpgrade(redefine), 15 * 60000);
    return null;
  }
  diagnostic("desktop.daemon_upgrade", { from: status.build ?? status.version, to: currentBuild(), redefine });
  try { if (redefine) await daemon.ensure(resident); else await daemon.restart(); }
  catch (error) { await daemonRequest(daemonSocket(), { type: "update-release", lease: lease.lease }).catch(() => {}); throw error; }
  return waitForDaemon(daemonSocket(), { timeoutMs: 300000, until: (next) => next.state === "ready" && next.pid !== status.pid });
}
/** Deferred upgrade: retried in the background; the window reconnects only after the service moved. */
async function retryResidentUpgrade(redefine) {
  residentUpgradeTimer = null;
  if (quitting || !managedService) return;
  if (connecting) { residentUpgradeTimer = setTimeout(() => void retryResidentUpgrade(redefine), 60000); return; }
  const status = await daemonRequest(daemonSocket(), { type: "status" }).catch(() => null);
  if (!status) return; // gone: the connection watcher reconnects
  const upgraded = await upgradeResidentService(status, { redefine }).catch((error) => { diagnostic("desktop.daemon_upgrade_failed", { error }); return null; });
  if (upgraded) reconnectResident();
}
/** The resident service restarted on a new port: reconnect and stay on the current page. */
function reconnectResident() {
  if (quitting || !managedService || connecting) return;
  const route = currentRoute();
  controlOrigin = null; childInstanceId = null;
  void connect(route);
}
/** The daemon connection dropped (restart, crash, launchd relaunch): follow the service. */
async function residentConnectionLost() {
  if (quitting || !managedService || connecting || !controlOrigin) return;
  const status = await waitForDaemon(daemonSocket(), { timeoutMs: 120000 }).catch(() => null);
  if (quitting || !managedService || connecting) return;
  if (status && status.origin === controlOrigin && status.instanceId === childInstanceId) return watchResidentService();
  // A new origin, or still no service: connect() reconnects or shows the usual retry dialog.
  reconnectResident();
}
/** Notifications of the resident service reach the app over its private socket. */
function watchResidentService() {
  if (daemonEvents) return;
  daemonEvents = daemonSubscribe(daemonSocket(), (event) => {
    if (event.type === "notification") void desktopNotifications.receive(event.notice, () => managedService && !quitting);
    if (event.type === "service" && event.state === "ready" && event.instanceId !== childInstanceId) reconnectResident();
  }, { desktop:true, onClose: () => {
    daemonEvents = null; desktopNotifications.clear();
    if (!quitting && managedService) setTimeout(() => void residentConnectionLost(), 3000);
  } });
}
async function residentServiceStatus() {
  if (!managedService) return { resident: false, state: child ? "owned" : "stopped", servicePid: child?.pid ?? null };
  const status = await daemonRequest(daemonSocket(), { type: "status" }).catch(() => null);
  return { resident, state: status?.state || "unavailable", pid: status?.pid ?? null, servicePid: status?.servicePid ?? null, startedAt: status?.startedAt ?? null, version: status?.version ?? null };
}
/** Change next-login and quit behavior without restarting the running service. */
async function setResidentService(next) {
  if (typeof next !== "boolean") throw Error($t("后台服务设置无效"));
  if (savingService || connecting || quitting) throw Error($t("客户端正在连接或退出，请稍后重试"));
  if (next === resident) return residentServiceStatus();
  savingService = true;
  try {
    await daemon.setPersistence(next);
    try { await saveResidentService(preferencesFile, next); }
    catch (error) { await daemon.setPersistence(resident); throw error; }
    resident = next;
    return await residentServiceStatus();
  } finally { savingService = false; }
}

async function changeStorageRoot(workspaceRoot){
  if(connecting||quitting)throw new Error($t("客户端正在连接或退出，数据目录未更改"));
  connecting=true;
  try {
    const owned = child;
    if (!owned) throw new Error($t("没有可停止的本机服务"));
    await new Promise((resolve,reject) => {
      const timer=setTimeout(()=>reject(new Error($t("本机服务未退出"))),15000);
      owned.once('exit',()=>{clearTimeout(timer);resolve();});
      owned.kill();
    });
    storage=desktopStoragePaths(controlRoot,{controlRoot,instance:app.isPackaged?'desktop':'desktop-dev',workspaceRoot,previousRuntimeRoots:JSON.parse(storage.BATON_RUNTIME_PREVIOUS_ROOTS)});
  } catch (error) {
    await appDialog({parent:window,kind:'error',title:$t("切换工作目录"),message:error.message,buttons:[$t("好")],cancelIndex:0});
    return;
  } finally { connecting=false; }
  await connect('/settings/workspace');
}

function syncCliSession() {
  // Serial publication prevents a late login result surviving a later logout.
  cliSessionSync = cliSessionSync.catch(() => {}).then(async () => {
    if (!controlOrigin || quitting) return;
    const origin = controlOrigin, instanceId = childInstanceId;
    const cookies = await session.defaultSession.cookies.get({ url: origin, name: 'baton_session' });
    const cookie = cookies.find(item => item.path === '/' && /^[a-f0-9]{64}$/.test(item.value));
    if (!cookie) { desktopNotifications.clear(); publishedCliParent = null; await unlink(cliSessionFile).catch(error => { if (error.code !== 'ENOENT') throw error; }); return; }
    const parentKey = `${instanceId}:${cookie.value}`;
    if (publishedCliParent === parentKey) return;
    desktopNotifications.clear();
    const response = await fetch(`${origin}/api/auth/cli-session`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000), headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: `baton_session=${cookie.value}` }, body: '{}' });
    if (!response.ok) { await unlink(cliSessionFile).catch(() => {}); return; }
    const grant = await response.json();
    if (!/^baton_session=[a-f0-9]{64}$/.test(grant.cookie) || origin !== controlOrigin || instanceId !== childInstanceId || quitting) return;
    const temporary = `${cliSessionFile}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ origin, instanceId, cookie: grant.cookie, expiresAt: grant.expiresAt }), { flag: 'wx', mode: 0o600 });
      await rename(temporary, cliSessionFile);
      publishedCliParent = parentKey;
    } finally { await unlink(temporary).catch(() => {}); }
  }).catch(error => diagnostic('desktop.cli_session_sync_failed', { code: error.code || 'unknown' }));
  return cliSessionSync;
}
async function installDefaultCli() {
  const installer = cliInstallation();
  if (!installer || installingCli) return;
  installingCli = true;
  try {
    const status = await installer.status();
    if (status.canInstall && !status.installed) await installer.install(status.profilePaths);
  } catch (error) { diagnostic('desktop.cli_install_failed', { code: error.code || 'unknown' }); }
  finally { installingCli = false; }
}

async function connect(preferredRoute=null) {
  if (connecting || quitting) return;
  connecting = true;
  window?.setTitle($t("Baton · 正在连接本机服务…"));
  try {
    if (managedService) { if (!controlOrigin || !await health(controlOrigin, childInstanceId)) await connectResidentService(); }
    else if (!child || !await health(controlOrigin, childInstanceId)) await startControlPlane();
    if (!quitting) {
      const route = await initialRoute(controlOrigin);
      if (route === "/setup") await window.loadURL(`${controlOrigin}/setup`, { extraHeaders: `X-Baton-Bootstrap: ${childBootstrapToken}\n` });
      else await window.loadURL(controlOrigin+(preferredRoute||''));
      window.setTitle("Baton");
      publishedCliParent = null;
      await syncCliSession();
    }
  } catch (error) {
    diagnostic("desktop.connection_failed", { error });
    if (!quitting && window && !window.isDestroyed()) {
      const response = await appDialog({ parent: window, kind: "error", title: $t("无法连接 Baton"), message: $t("无法连接本机服务。"), detail: $t("日志：{0}", [diagnostics().status().filePath]), buttons: [$t("重试"), $t("关闭")], defaultIndex: 0, cancelIndex: 1 });
      connecting = false;
      if (response === 0) return connect();
      app.quit();
    }
  } finally { connecting = false; }
}

async function external(url, origin = controlOrigin, parent = window) {
  if (!isExternalURL(url, origin)) return;
  const response = await appDialog({ parent, kind: "question", title: $t("打开外部链接"), message: $t("在系统浏览器打开外部链接？"), detail: new URL(url).origin, buttons: [$t("取消"), $t("打开")], defaultIndex: 0, cancelIndex: 0 });
  if (response === 1) await shell.openExternal(url);
}

function showWindow() {
  if (!window || window.isDestroyed()) return;
  app.dock?.show(); window.restore(); window.show(); window.focus();
}

function showWindowFromTray() {
  if (!window || window.isDestroyed()) return;
  window.webContents.send("desktop:tray-restore");
  showWindow();
}

function ensureTray() {
  if (tray) return;
  const image = nativeImage.createFromPath(join(sourceRoot, 'web/icons/trayTemplate.png'));
  image.setTemplateImage(true);
  tray = new Tray(image);
  tray.setToolTip("Baton");
  tray.setContextMenu(trayMenu());
}
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: $t("打开 Baton"), click: showWindowFromTray },
    { label: $t("设置…"), click: openSettings },
    { type: "separator" },
    { label: $t("退出 Baton"), click: () => app.quit() }
  ]);
}
/** Persist the interface language and rebuild host chrome; the renderer reloads itself. */
async function changeLanguage(value) {
  const next = normalizeLanguage(value);
  if (!next) throw new Error($t("语言无效"));
  await saveLanguage(preferencesFile, next);
  language = next;
  applyLanguage();
  if (window && !window.isDestroyed()) installMenu();
  tray?.setContextMenu(trayMenu());
  return { language, locale: currentLocale() };
}

async function changeCloseMode(mode) {
  if (typeof mode !== "string" || !Object.hasOwn(closeModes, mode)) throw new Error($t("关闭行为无效"));
  if (savingCloseMode) throw new Error($t("正在保存，请稍后重试"));
  savingCloseMode = true;
  try {
    if (mode === "tray") ensureTray();
    await saveCloseMode(preferencesFile, mode);
    closeMode = mode;
    if (mode === "quit") { showWindow(); tray?.destroy(); tray = null; }
    diagnostic("desktop.close_mode_changed", { closeMode });
    return desktopPreferences();
  } catch (error) {
    diagnostic("desktop.close_mode_failed", { error });
    if (closeMode !== "tray") { tray?.destroy(); tray = null; }
    showWindow();
    throw new Error($t("关闭行为未保存，保留原设置。请查看运行日志。"));
  } finally { savingCloseMode = false; }
}

function desktopPreferences() { return { platform: process.platform, closeMode }; }

/** Mirror the renderer's light/dark/system choice into native chrome and persist it for the next launch. */
async function changeAppearance(value) {
  const next = normalizeAppearance(value);
  if (!next) throw new Error($t("外观无效"));
  if (next === appearance && nativeTheme.themeSource === next) return;
  appearance = next;
  nativeTheme.themeSource = next;
  window?.setBackgroundColor(appearanceBackground());
  try { await saveAppearance(preferencesFile, next); }
  catch (error) { diagnostic("desktop.appearance_save_failed", { error }); }
}
function cliInstallation() {
  if (!app.isPackaged || process.platform !== 'darwin') return null;
  const launcher = join(dirname(app.getAppPath()), 'cli/baton');
  if (launcher.startsWith('/Volumes/') || launcher.includes('/AppTranslocation/')) return null;
  return createCliInstallation({ home: homedir(), launcher, shell: userInfo().shell || '/bin/zsh', zdotdir: process.env.ZDOTDIR });
}
const cliUnavailable = () => ({ supported: false, canInstall: false, installed: false, message: $t("请先将 Mac 安装包移到持久位置（建议应用程序），从打包客户端打开；Web/源码模式不安装 Shell 命令。") });
function openSettings() { showWindow(); if (controlOrigin) void window.loadURL(`${controlOrigin}/settings/general`); else void connect(); }
function applyCloseMode() {
  if (closeMode === "quit") { app.quit(); return; }
  try { ensureTray(); window.hide(); app.dock?.hide(); diagnostic("desktop.window_hidden"); }
  catch (error) { diagnostic("desktop.tray_failed", { error }); showWindow(); }
}
async function closeWindow() {
  if (savingCloseMode || closingPrompt) return;
  if (closeMode || existsSync(join(controlRoot,'workspace-service.json'))) { applyCloseMode(); return; }
  closingPrompt = true;
  try {
    const response = await appDialog({ parent: window,
      kind: "question", title: $t("关闭 Baton"), message: $t("关闭主窗口时，你希望如何处理？"),
      detail: $t("选择会保存，可随时在「设置 → 常规」修改。保留在菜单栏会继续运行本机后台；可从 Baton 菜单退出。"),
      buttons: [$t("退出程序"), $t("保留在菜单栏"), $t("取消")], defaultIndex: 2, cancelIndex: 2
    });
    if (quitting || ![0, 1].includes(response)) return;
    await changeCloseMode(response === 0 ? "quit" : "tray");
    if (!quitting) applyCloseMode();
  } catch (error) {
    diagnostic("desktop.close_failed", { error }); showWindow();
    if (!quitting) await appDialog({ parent: window, kind: "error", title: $t("关闭行为未保存"), message: $t("关闭行为未保存，窗口保持打开。"), detail: $t("日志：{0}", [diagnostics().status().filePath]), buttons: [$t("知道了")], cancelIndex: 0 });
  } finally { closingPrompt = false; }
}

// App-styled About window reusing the app-dialog system; the macOS menu no
// longer triggers the system About panel (orderFrontStandardAboutPanel).
function showAboutDialog() {
  const parent = window && !window.isDestroyed() ? window : null;
  void appDialog({ parent, kind: "about",
    title: $t("关于 Baton"), message: $t("版本 {0}", [appVersion()]),
    versions: {Electron:process.versions.electron, Chromium:process.versions.chrome, Node:process.versions.node},
    buttons: [$t("好")], cancelIndex: 0
  }).catch(error => diagnostic("desktop.about_failed", { error }));
}

async function prepareUpdateRestart() {
  if (installingCli || savingCloseMode || closingPrompt || connecting) throw new Error($t("客户端仍在保存或连接，请稍后再重启安装"));
  // The resident service keeps running across the app update and restarts on the new code when the restart lease is available.
  if (resident) return;
  if (managedService) {
    const result = await daemonRequest(daemonSocket(), {type:'update-prepare'});
    if (!result.ok) throw Error($t("后台仍在处理其他操作，请稍后再重启安装"));
    restartReservation = {lease:result.lease};
    return;
  }
  const owned = child;
  if (!owned?.connected) throw new Error($t("无法确认当前执行状态，请重新连接后再更新"));
  const id = randomBytes(18).toString('hex');
  await new Promise((resolve, reject) => {
    const finish = error => { clearTimeout(timer); owned.off('message', receive); error ? reject(error) : resolve(); };
    const receive = message => {
      if (message?.type !== 'baton-update-readiness' || message.id !== id || owned !== child) return;
      if (message.ready === true) { restartReservation = { child: owned, id }; finish(); }
      else finish(new Error($t("后台仍在处理其他操作，请稍后再重启安装")));
    };
    const timer = setTimeout(() => { if (owned.connected) owned.send({type:'baton-update-release',id},()=>{}); finish(new Error($t("无法确认后台已空闲，未重启，请稍后重试"))); }, 5000);
    owned.on('message', receive);
    owned.send({ type:'baton-update-prepare', id }, error => { if (error) finish(new Error($t("后台连接已断开，未重启"))); });
  });
}
function releaseUpdateRestart() {
  if (resident) return;
  if (restartReservation?.lease) void daemonRequest(daemonSocket(), {type:'update-release',lease:restartReservation.lease}).catch(()=>{});
  if (restartReservation?.child?.connected) restartReservation.child.send({type:'baton-update-release',id:restartReservation.id},()=>{});
  restartReservation = null;
}
async function startApplicationUpdates() {
  let nativeInstall = false;
  if (app.isPackaged && process.platform === 'darwin') {
    try {
      const {stderr} = await promisify(execFile)('/usr/bin/codesign',['-dv','--verbose=4',app.getPath('exe')],{timeout:5000});
      nativeInstall = /^Authority=Developer ID Application:/m.test(stderr) && /^TeamIdentifier=[A-Z0-9]{10}$/m.test(stderr);
    } catch (error) { diagnostic('desktop.update_signature_check_failed',{error}); }
  }
  const currentVersion = app.isPackaged ? app.getVersion() : JSON.parse(await readFile(join(sourceRoot,'package.json'),'utf8')).version;
  // An unreadable preference file keeps the default stable channel rather than blocking updates.
  const channel = await readUpdateChannel(preferencesFile).catch(error => { diagnostic('desktop.update_channel_read_failed',{error}); return 'stable'; });
  const preferences = await readUpdatePreferences(preferencesFile).catch(error => {
    diagnostic('desktop.update_preferences_read_failed',{error});
    return {automaticUpdates: false};
  });
  applicationUpdates = createApplicationUpdates({ ...preferences, currentVersion, packaged: app.isPackaged && process.platform === 'darwin',
    nativeInstall, channel, cacheRoot: () => join(controlRoot,configDirs.updates), prepareRestart: prepareUpdateRestart, releaseRestart: releaseUpdateRestart,
    readLatest: () => fetchLatestRelease((url, options) => net.fetch(url, options)),
    readAll: () => fetchReleases((url, options) => net.fetch(url, options)),
    saveIgnored: version => saveIgnoredUpdate(preferencesFile, version),
    saveAutomatic: value => saveAutomaticUpdates(preferencesFile, value),
    saveChannel: value => saveUpdateChannel(preferencesFile, value),
    downloadInstaller: (release, cache, progress, options) => downloadReleaseInstaller(release, cache, progress, { ...options, fetcher: (url, init) => net.fetch(url, init) }),
    openInstaller: path => shell.openPath(path), onDiagnostic: error => diagnostic('desktop.update_failed',{error}),
    createNativeUpdater(release, onProgress, onFailure) {
      let updater;
      return {
        async download(version) {
          const {default: module} = await import('electron-updater');
          updater = new module.MacUpdater({provider:'generic',url:release.feedUrl});
          // Every Release (beta included) ships latest-mac.yml under its own fixed tag URL.
          updater.channel = 'latest'; updater.allowPrerelease = release.channel === 'beta'; updater.allowDowngrade = false;
          updater.autoDownload = false; updater.autoInstallOnAppQuit = false; updater.autoRunAppAfterInstall = true;
          updater.on('error', onFailure);
          updater.on('download-progress', onProgress);
          const result = await updater.checkForUpdates();
          if (!result || result.updateInfo.version !== version) throw new Error($t("更新元数据与所选版本不一致，请前往 Release 核对"));
          await updater.downloadUpdate();
        },
        install() { if (!updater) throw new Error($t("原生更新器尚未就绪")); updater.quitAndInstall(false,true); }
      };
    }
  });
  applicationUpdates.subscribe(value => {
    if (window && !window.isDestroyed() && isConsoleURL(window.webContents.getURL(),controlOrigin)) window.webContents.send('desktop:updates:changed',value);
  });
  window.webContents.on('did-finish-load', () => {
    if (isConsoleURL(window.webContents.getURL(),controlOrigin)) window.webContents.send('desktop:updates:changed',applicationUpdates.snapshot());
  });
  if (isConsoleURL(window.webContents.getURL(),controlOrigin)) window.webContents.send('desktop:updates:changed',applicationUpdates.snapshot());
  applicationUpdates.start();
}
async function checkApplicationUpdates() {
  showWindow();
  if (controlOrigin) await window.loadURL(controlOrigin + '/settings/updates');
  await applicationUpdates?.check();
}

let externalWorkspace = null;
// A credential-free Baton health request. A private certificate may be inspected here;
 // the password request below uses a separate, fingerprint-verified session.
async function inspectWorkspace(origin) {
  return new Promise((resolve,reject) => {
    const secure = new URL(origin).protocol === 'https:';
    const get = secure ? getHttps : getHttp;
    const req = get(origin+'/healthz',{agent:false,...(secure && {rejectUnauthorized:false}),signal:AbortSignal.timeout(4500)}, res => {
      const socket = res.socket;
      const fingerprint = secure ? socket.getPeerCertificate().fingerprint256 : null;
      const trusted = socket.authorized;
      let body = '';
      res.on('error',reject);
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; if (body.length > 2048) req.destroy(Error('Invalid health response')); });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (data.service !== 'baton-workspace' || (secure && !fingerprint)) throw Error();
          resolve({fingerprint,trusted, ready:res.statusCode === 200 && data.status === 'ready'});
        } catch { reject(Error($t("无法连接工作空间，请检查地址和证书"))); }
      });
    });
    req.on('error',reject);
  });
}
async function openExternalWorkspace(address, name, password) {
  if (externalWorkspace) { externalWorkspace.focus(); return; }
  const origin = workspaceOrigin(address), target = new URL(origin);
  if (typeof name !== 'string' || !name.trim() || name.length > 64 || typeof password !== 'string' || !password || password.length > 128) throw Error($t("用户名或密码错误"));
  const {trusted,fingerprint} = await inspectWorkspace(origin);
  if (fingerprint && !trusted) {
    const consent = await appDialog({parent:window,kind:'question',title:$t("确认服务器证书"),message:origin,detail:'SHA-256\n'+fingerprint,
      buttons:[$t("取消"),$t("信任并登录")],defaultIndex:0,cancelIndex:0});
    if (consent !== 1) throw Error($t("已取消"));
  }
  const remote = new BrowserWindow({parent:window, modal:true, show:false, title:origin, width:1240, height:800,
    webPreferences:{partition:'baton-login-'+randomBytes(12).toString('hex'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  externalWorkspace = remote;
  const contents = remote.webContents;
  const partition = contents.session;
  contents.setWindowOpenHandler(({url, frameName}) => {
    if (frameName === 'baton-message-browser') void external(url, null, remote);
    return {action:'deny'};
  });
  partition.setPermissionRequestHandler((_contents,_permission,done)=>done(false));
  let signedIn = false;
  const restrict = (event,url) => {
    const next = new URL(url);
    if (next.origin !== origin || next.username || next.password) {event.preventDefault(); return;}
    if (next.pathname === '/signed-out' || (signedIn && next.pathname === '/login')) {
      event.preventDefault(); remote.close();
    }
  };
  contents.on('will-navigate', restrict);
  contents.on('will-redirect', restrict);
  contents.on('did-navigate',(_event,url)=>{if (new URL(url).pathname === '/tasks') signedIn=true;});
  if (fingerprint) partition.setCertificateVerifyProc((request,done) => {
    const same = request.hostname === target.hostname && new X509Certificate(request.certificate.data).fingerprint256 === fingerprint;
    done(same ? 0 : -2);
  });
  let closing = false;
  remote.on('close',event=>{
    if (closing || contents.isDestroyed() || !contents.getURL().startsWith(origin+'/')) return;
    event.preventDefault(); closing=true;
    // Revoke the remote login on an ordinary window close as well as an explicit logout.
    void Promise.race([
      contents.executeJavaScript("fetch('/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.ok)"),
      new Promise(resolve=>setTimeout(resolve,1500)),
    ]).catch(()=>{}).finally(()=>{if (!remote.isDestroyed()) remote.destroy();});
  });
  remote.once('closed',()=>{externalWorkspace=null;void partition.clearStorageData().catch(()=>{});});
  try {
    const result = await partition.fetch(origin+'/login',{method:'POST',redirect:'error',credentials:'include',
      headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify({name:name.trim(),password,device:hostname()}),signal:AbortSignal.timeout(15000)});
    if (!result.ok) throw Error(result.status === 401 ? $t("用户名或密码错误") : $t("登录失败，请重试"));
    const data = await result.json();
    await remote.loadURL(origin+(data.mode === 'local' ? '/tasks' : '/'));
    signedIn = true;
    remote.show();
  } catch (error) { if (!remote.isDestroyed()) remote.destroy(); throw error; }

}

function installMenu() {
  const contents = window.webContents;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ label: "Baton", submenu: [
      { id: "about-baton", label: $t("关于 Baton"), click: showAboutDialog }, { type: "separator" },
      { label: $t("设置…"), accelerator: "Command+,", click: openSettings },
      { label: $t("检查更新…"), click: () => { void checkApplicationUpdates().catch(error => diagnostic('desktop.update_check_failed',{error})); } },
      { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" }, { label: $t("退出 Baton"), accelerator: "Command+Q", click: () => app.quit() }
    ] }] : []),
    { role: "editMenu" },
    { label: $t("导航"), submenu: [
      { label: $t("首页 / 重新连接"), accelerator: "CmdOrCtrl+0", click: () => { showWindow(); void connect(); } },
      { label: $t("刷新"), accelerator: "CmdOrCtrl+R", click: () => contents.reload() },
      { label: $t("后退"), accelerator: "CmdOrCtrl+[", click: () => { if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); } },
      { label: $t("前进"), accelerator: "CmdOrCtrl+]", click: () => { if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); } },
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }
    ] }, { role: "windowMenu" }
  ]));
}

async function start() {
  try { language = await readLanguage(preferencesFile) ?? "system"; }
  catch (error) { diagnostic("desktop.language_read_failed", { error }); }
  applyLanguage();
  const location=await readStorageLocation(controlRoot,defaultDesktopLocation({controlRoot,packaged:app.isPackaged,env:process.env}));
  storage=desktopStoragePaths(controlRoot,{controlRoot,instance:app.isPackaged?'desktop':'desktop-dev',workspaceRoot:location.workspaceRoot,previousRuntimeRoots:location.previousRuntimeRoots});
  // A saved locator is authoritative. A disconnected data volume must never
  // look like a fresh instance on the system disk.
  const savedLocator=await lstat(join(controlRoot,'storage.json')).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(savedLocator&&!(await lstat(storage.dataRoot).catch(error=>{if(error.code==='ENOENT')return null;throw error;}))?.isDirectory())throw new Error($t("配置的数据盘或实例目录不可访问，请重新连接原数据盘；未创建新实例。"));
  await mkdir(storage.dataRoot,{recursive:true,mode:0o700});
  if (!savedLocator) await writeStorageLocation(controlRoot,location);
  // Hard protection: a legacy default location with real instance data must
  // never be silently replaced by a fresh instance under the new data home.
  const legacyRoot = !edition.bate && legacyDesktopDataRoot({ packaged: app.isPackaged, userData: previousUserData, env: process.env, sourceRoot });
  if (legacyRoot && await legacyDataRequiresMigration({ legacyRoot, currentDatabasePath: storage.BATON_DB_PATH })) {
    const command = app.isPackaged
      ? `ELECTRON_RUN_AS_NODE=1 "${process.execPath}" "${join(process.resourcesPath, "scripts", "migrate-data-home.mjs")}" --yes`
      : "node scripts/migrate-data-home.mjs --yes";
    diagnostic("desktop.legacy_data_detected", { legacyRoot, dataRoot: storage.dataRoot });
    await appDialog({ kind: "error", title: $t("需要先搬迁实例数据"), message: $t("检测到旧默认位置的应用数据，客户端未按新实例启动。"),
      detail: migrationGuidance({ legacyRoot, targetRoot: storage.dataRoot, command }), buttons: [$t("退出")], cancelIndex: 0 });
    app.quit();
    return;
  }
  try { searchShortcuts = await readSearchShortcuts(preferencesFile); closeMode = await readCloseMode(preferencesFile); appearance = await readAppearance(preferencesFile) ?? appearance; }
  catch (error) { diagnostic("desktop.preferences_read_failed", { error }); }
  // Resident by default for the real instance; tests and other roots opt in explicitly.
  const residentChoice = await readResidentService(preferencesFile).catch(() => null);
  // launchd only exists on macOS; other platforms always own the service as a child process.
  resident = process.platform === "darwin" && (process.env.BATON_DESKTOP_RESIDENT === "0" ? false : process.env.BATON_DESKTOP_RESIDENT === "1" ? true : residentChoice ?? standardInstance());
  daemon = residentDaemon();
  nativeTheme.themeSource = appearance;
  nativeTheme.on("updated", () => { if (window && !window.isDestroyed()) window.setBackgroundColor(appearanceBackground()); });
  session.defaultSession.cookies.on('changed', (_event, cookie) => {
    if (cookie.name === 'baton_session' && cookie.domain === '127.0.0.1') void syncCliSession();
  });
  void installDefaultCli();
  // Copy buttons use navigator.clipboard.writeText; only that write is granted, and only to the console origin.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allowsConsolePermission(permission, details?.requestingUrl, controlOrigin)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => allowsConsolePermission(permission, requestingOrigin, controlOrigin));
  app.dock?.setIcon(join(sourceRoot, 'web/icons/application-dock.png'));
  window = new BrowserWindow({ ...(process.platform === "darwin" ? { titleBarStyle:"hiddenInset", trafficLightPosition:{x:16,y:15} } : {}), width: 1320, height: 860, minWidth: 760, minHeight: 560, title: "Baton", icon: join(sourceRoot, 'web/icons/application-dock.png'), backgroundColor: appearanceBackground(),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false, preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)) }
  });
  const contents = window.webContents;
  if (process.platform === 'darwin') contents.on('before-input-event', (_event, input) => {
    // Let explicitly bound search keys reach the renderer ahead of native menu accelerators.
    const bound = input.meta && !input.control && !input.alt && !input.shift &&
      Object.values(searchShortcuts).includes('⌘' + input.key.toUpperCase());
    contents.setIgnoreMenuShortcuts(Boolean(bound && isConsoleURL(contents.getURL(), controlOrigin)));
  });
  ipcMain.handle('desktop:notice:settings', async (event,...args) => {
    if (args.length || process.platform !== 'darwin' || !isSettingsSender(event,contents,controlOrigin,'/settings/notifications')) throw Error($t("请在本机管理通知"));
    await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=' + edition.bundleId);
  });
  ipcMain.handle('desktop:notice:open', (event,id) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
        !isConsoleURL(event.senderFrame.url,controlOrigin) || typeof id !== 'string') return;
    return desktopNotifications.openFallback(id);
  });
  ipcMain.handle('desktop:updates:status', (event, ...args) => {
    if (args.length || event.sender !== contents || event.senderFrame !== contents.mainFrame || !isConsoleURL(event.senderFrame?.url,controlOrigin)) throw new Error($t("仅允许应用主窗口读取更新状态"));
    return applicationUpdates?.snapshot() || {phase:'idle',currentVersion:app.getVersion(),message:$t("更新器正在启动…")};
  });
  for (const [command, method] of [['check','check'],['download','download'],['install','install']]) {
    ipcMain.handle('desktop:updates:' + command, (event, ...args) => {
      if (args.length || connecting || !isUpdateSender(event,contents,controlOrigin) || !applicationUpdates) throw new Error($t("请在设置 → 更新中操作"));
      return applicationUpdates[method]();
    });
  }
  ipcMain.handle('desktop:updates:respond', (event, ...args) => {
    if (args.length !== 2 || connecting || !applicationUpdates || event.sender !== contents || event.senderFrame !== contents.mainFrame
      || !isConsoleURL(event.senderFrame?.url, controlOrigin) || !/^\/(tasks|runs|agents|roles|teams|workflows|communication|automations|marketplace|mcp-marketplace|manual|settings)(?:\/|$)/.test(new URL(event.senderFrame.url).pathname))
      throw new Error($t("更新操作不可用"));
    return applicationUpdates.respond(...args);
  });
  ipcMain.handle('desktop:updates:automatic', (event, ...args) => {
    if (args.length !== 1 || connecting || !isUpdateSender(event,contents,controlOrigin) || !applicationUpdates) throw new Error($t("请在设置 → 更新中操作"));
    return applicationUpdates.setAutomaticUpdates(args[0]);
  });
  // Channel choice: settings → updates only; the controller validates, saves and re-checks.
  ipcMain.handle('desktop:updates:channel', (event, ...args) => {
    if (args.length !== 1 || connecting || !isUpdateSender(event,contents,controlOrigin) || !applicationUpdates) throw new Error($t("请在设置 → 更新中操作"));
    return applicationUpdates.setChannel(args[0]);
  });
  // Synchronous on purpose: the preload gives the page its language and catalog before any
  // interface module evaluates, so translated module constants need no top-level await.
  // Other frames and origins receive null and keep the source language.
  ipcMain.on("desktop:locale:get", event => {
    const allowed = event.sender === contents && event.senderFrame === contents.mainFrame && isConsoleURL(event.senderFrame?.url, controlOrigin);
    event.returnValue = allowed ? { language, locale: currentLocale(), messages: localeMessages } : null;
  });
  ipcMain.handle("desktop:language:set", (event, value) => {
    if (!isPreferencesSender(event, contents, controlOrigin)) throw new Error($t("仅允许客户端常规设置访问"));
    return changeLanguage(value);
  });
  ipcMain.on("desktop:search-shortcuts:get", event => {
    const allowed = process.platform === "darwin" && event.sender === contents && event.senderFrame === contents.mainFrame && isConsoleURL(event.senderFrame?.url, controlOrigin);
    event.returnValue = allowed ? { current: searchShortcuts, defaults: defaultSearchShortcuts, choices: searchShortcutChoices } : null;
  });
  ipcMain.handle("desktop:search-shortcuts:set", async (event, value) => {
    if (!isPreferencesSender(event, contents, controlOrigin) || process.platform !== "darwin") throw new Error($t("仅允许 Mac 客户端常规设置修改"));
    searchShortcuts = await saveSearchShortcuts(preferencesFile, value);
    return searchShortcuts;
  });
  ipcMain.handle("desktop:preferences:get", event => {
    if (!isPreferencesSender(event, contents, controlOrigin)) throw new Error($t("仅允许客户端常规设置访问"));
    return desktopPreferences();
  });
  ipcMain.handle("desktop:appearance:set", (event, value) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame || !isConsoleURL(event.senderFrame?.url, controlOrigin)) throw new Error($t("仅允许应用主窗口同步外观"));
    return changeAppearance(value);
  });
  function requireLoginPage(event) {
    if(event.sender !== contents || event.senderFrame !== contents.mainFrame || !isConsoleURL(event.senderFrame?.url,controlOrigin) ||
       !['/login','/setup.html'].includes(new URL(event.senderFrame.url).pathname)) throw Error($t("请从登录页选择工作空间"));
  }
  ipcMain.handle("desktop:workspace:choices", async (event,address,action) => {
    requireLoginPage(event);
    if (address === undefined) {
      let machineName = hostname();
      if (process.platform === 'darwin') {
        try {
          const {stdout} = await promisify(execFile)('/usr/sbin/scutil', ['--get','ComputerName'], {timeout:1000});
          machineName = stdout.trim() || machineName;
        } catch { /* The system host name is sufficient if ComputerName is unset. */ }
      }
      return {...await readWorkspaceChoices(preferencesFile), machineName};
    }
    return selectWorkspace(preferencesFile,address === 'local' ? address : workspaceOrigin(address),action);
  });
  ipcMain.handle("desktop:workspace:health", async (event,address) => {
    requireLoginPage(event);
    if (address === 'local') return await health(controlOrigin,childInstanceId) ? 'ready' : 'offline';
    const origin = workspaceOrigin(address);
    if (!(await readWorkspaceChoices(preferencesFile)).addresses.includes(origin)) return 'offline';
    try { return (await inspectWorkspace(origin)).ready ? 'ready' : 'unavailable'; } catch { return 'offline'; }
  });
  ipcMain.handle("desktop:workspace:login", (event,address,name,password) => {
    requireLoginPage(event);
    return openExternalWorkspace(address,name,password);
  });
  ipcMain.handle("desktop:service:status", event => {
    if (!isWorkspaceSender(event, contents, controlOrigin)) throw new Error($t("仅允许客户端工作空间设置访问"));
    return residentServiceStatus();
  });
  ipcMain.handle("desktop:service:resident", (event, value) => {
    if (!isWorkspaceSender(event, contents, controlOrigin) || process.platform !== "darwin") throw new Error($t("仅允许 Mac 客户端工作空间设置修改"));
    return setResidentService(value);
  });
  ipcMain.handle("desktop:preferences:set", (event, mode) => {
    if (!isPreferencesSender(event, contents, controlOrigin) || process.platform !== "darwin") throw new Error($t("仅允许 Mac 客户端常规设置修改"));
    return changeCloseMode(mode);
  });
  ipcMain.handle("desktop:workspace:open-directory", async (event, ...args) => {
    const pageURL = event.senderFrame?.url;
    if (args.length || event.sender !== contents || event.senderFrame !== contents.mainFrame
      || !isConsoleURL(pageURL, controlOrigin)) throw new Error($t("无法打开工作目录"));
    const pathname = new URL(pageURL).pathname;
    const runId = pathname.match(/^\/runs\/([^/]+)$/)?.[1];
    if (!runId && !isWorkspaceSettingsPath(pathname)) throw new Error($t("无法打开工作目录"));
    // The compact view is bounded (docs/28); the summary view grows with Run history
    // and could exceed the timeout on large tasks although only the path is needed.
    const endpoint = runId ? `/api/runs/${encodeURIComponent(runId)}/workspace?view=compact` : "/api/settings/workspace";
    let response;
    try {
      response = await contents.session.fetch(controlOrigin + endpoint, {
        credentials: "include", redirect: "error", signal: AbortSignal.timeout(5000)
      });
    } catch (error) {
      // Business routes wait for Store initialization. Its workspace phase mkdir/chmod/locks the
      // data root, which on an external volume waits for macOS file access (business.slow phase
      // "workspace": 11-33 s observed). Report that instead of a raw TimeoutError.
      if (error?.name === "TimeoutError" || error?.name === "AbortError") throw new Error($t("本机服务尚未就绪，可能正在等待磁盘访问授权，请稍后重试"));
      throw new Error($t("无法连接本机服务，请确认 Baton 正在运行"));
    }
    if (!response.ok) throw new Error($t("无法读取工作目录，请确认已登录"));
    const data = await response.json();
    const directory = runId ? data.run?.task?.workspacePath : data.businessRoot;
    if ((runId && data.run?.id !== runId) || typeof directory !== "string" || !isAbsolute(directory)
      || !(await lstat(directory).catch(() => null))?.isDirectory() || contents.mainFrame.url !== pageURL) throw new Error($t("工作目录不可用"));
    const error = await shell.openPath(directory);
    if (error) throw new Error($t("打开工作目录失败：{0}", [error]));
    return true;
  });
  ipcMain.handle("desktop:workspace:copy-path", (event, text) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame
      || !isConsoleURL(event.senderFrame?.url, controlOrigin)
      || typeof text !== "string" || !text || text.length > 32768) throw new Error($t("无法复制工作目录"));
    const pathname = new URL(event.senderFrame.url).pathname;
    if (!/^\/runs\/[^/]+$/.test(pathname) && !isWorkspaceSettingsPath(pathname) && pathname !== "/settings/logs") throw new Error($t("无法复制工作目录"));
    clipboard.writeText(text);
    return true;
  });
  ipcMain.handle('desktop:cli:status', async (event, ...args) => {
    if (args.length || !isCliSender(event, contents, controlOrigin)) throw new Error($t("仅允许客户端 CLI 设置读取 CLI 安装状态"));
    return cliInstallation()?.status() || cliUnavailable();
  });
  ipcMain.handle('desktop:cli:install', async (event, ...args) => {
    if (args.length || !isCliSender(event, contents, controlOrigin) || quitting) throw new Error($t("仅允许客户端 CLI 设置安装 CLI"));
    if (installingCli) throw new Error($t("CLI 安装正在进行，请稍后重试"));
    const installer = cliInstallation();
    if (!installer) return cliUnavailable();
    installingCli = true;
    try {
      const status = await installer.status();
      if (!status.canInstall) return status;
      const accepted = await confirmCliInstallation({ BrowserWindow, parent: window, status, signal: shellEnvironmentAbort.signal, backgroundColor: appearanceBackground() });
      if (!accepted || quitting || !isCliSender(event, contents, controlOrigin)) return { ...status, cancelled: true };
      const result = await installer.install(status.profilePaths);
      diagnostic('desktop.cli_installed', { installed: result.installed });
      return result;
    } catch (error) {
      diagnostic('desktop.cli_install_failed', { code: error.code || 'unknown' });
      return { ...(await installer.status()), installed: false, message: error.code?.startsWith('CLI_') ? error.message : $t("CLI 安装未完成，请检查安装目录和配置文件权限后重试；不使用 sudo。") };
    } finally { installingCli = false; }
  });
  // Presentation only: the authenticated server includes desktop CSS before
  // first paint, including login redirects. This marker grants no authority.
  contents.setUserAgent(`${contents.getUserAgent()} BatonDesktop/1`);
  contents.on("will-navigate", (event, url) => { if (!isConsoleURL(url, controlOrigin)) { event.preventDefault(); void external(url); } });
  contents.on("will-redirect", (event, url) => { if (!isConsoleURL(url, controlOrigin)) event.preventDefault(); });
  contents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === "baton-message-browser") void external(url, null);
    else if (isConsoleURL(url, controlOrigin)) void window.loadURL(url);
    else void external(url);
    return { action: "deny" };
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("render-process-gone", (_event, details) => { diagnostic("desktop.renderer_gone", { details }); if (!quitting) void connect(); });
  contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    diagnostic("desktop.load_failed", { code, description, isMainFrame });
    if (isMainFrame && code !== -3 && !connecting && !quitting) void connect();
  });
  window.on("close", event => {
    if (quitting || process.platform !== "darwin") return;
    event.preventDefault();
    void closeWindow();
  });
  if (process.platform === "darwin" && closeMode === "tray") {
    try { ensureTray(); } catch (error) { diagnostic("desktop.tray_failed", { error }); }
  }
  installMenu();
  await connect();
  await startApplicationUpdates();
}

// Squirrel closes the windows before Electron sends app.before-quit. Let the
// updater close the window even when normal closes hide Baton in the tray.
autoUpdater.on("before-quit-for-update", () => { quitting = true; });
app.on("window-all-closed", () => app.quit());
app.on("activate", showWindow);
app.on("before-quit", () => { quitting = true; clearTimeout(residentUpgradeTimer); daemonEvents?.close(); desktopNotifications.stop(); applicationUpdates?.stop(); shellEnvironmentAbort.abort(); tray?.destroy(); tray = null; child?.kill(); });
