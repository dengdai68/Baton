import { readRendererStyles } from "./helpers/renderer-styles.mjs";
import { readRendererSource } from "./helpers/renderer-source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile, mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { allowsConsolePermission, isConsoleURL, isExternalURL, isPreferencesSender, isWorkspaceSettingsPath, isCliSender, health, initialRoute } from "../apps/electron/policy.mjs";
import { desktopBrowserPaths, desktopControlPlaneEnvironment, desktopStoragePaths, legacyDesktopDataRoot, resolveDesktopDataRoot } from "../apps/electron/runtime-paths.mjs";
import { readWorkspaceChoices, selectWorkspace, normalizeAppearance, normalizeCloseMode, readAppearance, readCloseMode, saveAppearance, saveCloseMode, readLanguage, saveLanguage, readUpdateChannel, saveUpdateChannel } from "../apps/electron/preferences.mjs";
import { confirmCliInstallation } from "../apps/electron/cli-confirmation.mjs";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { $t, $tm } from "../client/i18n.mjs";
// Source assertions predate $t(): compare the original wording, not the call form.
const sourceWording = text => text.replace(/\$\{\$t\(("(?:[^"\\]|\\.)*")\)\}/g, (_, literal) => JSON.parse(literal)).replace(/\$t\(("(?:[^"\\]|\\.)*")\)/g, '$1');

test("CLI and close preferences accept only their own Settings entry", () => {
  const origin = "http://127.0.0.1:51983", mainFrame = { url: `${origin}/settings/cli` }, contents = { mainFrame };
  const event = { sender: contents, senderFrame: mainFrame };
  assert.equal(isCliSender(event, contents, origin), true);
  assert.equal(isPreferencesSender(event, contents, origin), false);
  assert.equal(isCliSender({ ...event, sender: {} }, contents, origin), false);
  assert.equal(isCliSender({ ...event, senderFrame: { ...mainFrame } }, contents, origin), false);
  for (const path of ["general", "appearance", "workspace", "cli/other"]) {
    mainFrame.url = `${origin}/settings/${path}`;
    assert.equal(isCliSender(event, contents, origin), false);
    assert.equal(isPreferencesSender(event, contents, origin), path === "general");
  }
  mainFrame.url = "http://127.0.0.1:4310/settings/cli";
  assert.equal(isCliSender(event, contents, origin), false);
});

test("desktop first-run routing never treats unknown state as configured", async () => {
  const response = (body, ok = true) => async () => ({ ok, json: async () => body });
  assert.equal(await initialRoute("http://127.0.0.1:12345", response({ configured: false, available: true })), "/setup");
  assert.equal(await initialRoute("http://127.0.0.1:12345", response({ configured: true, available: false })), "/");
  for (const body of [{}, { configured: false, available: false }]) {
    await assert.rejects(initialRoute("http://127.0.0.1:12345", response(body)));
  }
  await assert.rejects(initialRoute("http://127.0.0.1:12345", response({}, false)));
  await assert.rejects(initialRoute("http://127.0.0.1:12345", async () => { throw new Error("timeout"); }), /timeout/);
});

test("login only offers application setup and never source commands or downloads", async () => {
  const source = await readFile(new URL("../web/login.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../web/login.html", import.meta.url), "utf8");
  assert.doesNotMatch(source + html, /auth:setup|source-setup-guidance|owned-setup-guidance|client-download|BatonDesktop/);
  for (const status of [{configured:true},{configured:false,available:true},{configured:false,available:false}]) {
    const nodes=new Map();const get=key=>{if(!nodes.has(key))nodes.set(key,{hidden:true,focus(){},addEventListener(){},querySelector:get,username:{focus(){}}});return nodes.get(key);};
    vm.runInNewContext(source.replace(/^import .*\n/m, ""),{document:{querySelector:get,documentElement:{}},AbortSignal,$t,$tm,localizeStatic(){},fetch:async()=>({ok:true,json:async()=>status})});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(get("#login-form").hidden,!status.configured);
    if(!status.configured)assert.equal(get("#desktop-setup-guidance").hidden,false);
  }
});

test("client package metadata is aligned without in-app client-download links", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(lock.version,manifest.version); assert.equal(lock.packages[""].version,manifest.version);
  for(const key of ["auth:setup","start:server","dev:server"])assert.equal(manifest.scripts[key],undefined);
  for(const page of ["index.html","login.html"])assert.doesNotMatch(await readFile(new URL("../web/"+page,import.meta.url),"utf8"),/client-download|下载 Mac 客户端/);
});

test("Mac close preference is explicit, persistent and fails without changing saved state", async t => {
  const root = await mkdtemp(join((await import("node:os")).tmpdir(), "af-close-preference-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "desktop-preferences.json");
  assert.equal(await readCloseMode(path), null);
  assert.equal(normalizeCloseMode("unknown"), null);
  await saveCloseMode(path, "tray");
  assert.equal(await readCloseMode(path), "tray");
  await assert.rejects(saveCloseMode(path, "unknown"), /无效/);
  for (const invalid of [null, {}, ["tray"], new String("tray")]) {
    assert.equal(normalizeCloseMode(invalid), null);
    await assert.rejects(saveCloseMode(path, invalid), /无效/);
  }
  assert.equal(await readCloseMode(path), "tray");
  await writeFile(path, "invalid JSON");
  assert.equal(await readCloseMode(path), null);
  await writeFile(path, "null");
  assert.equal(await readCloseMode(path), null);
  await saveCloseMode(path, "quit");
  assert.equal(await readCloseMode(path), "quit", "preserve an existing explicit choice");
  await writeFile(join(root, "blocked"), "not a directory");
  await assert.rejects(saveCloseMode(join(root, "blocked", "preferences.json"), "tray"));
});

test("forgetting a login address preserves other choices and falls back to the built-in workspace", async t => {
  const root = await mkdtemp(join((await import("node:os")).tmpdir(), "baton-login-choices-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "preferences.json");
  const first = "https://one.example", second = "http://127.0.0.1:9443";
  await Promise.all([selectWorkspace(path, first), selectWorkspace(path, second)]);
  await selectWorkspace(path, first, "remove");
  assert.deepEqual(await readWorkspaceChoices(path), { addresses: [second], selected: second });
  await selectWorkspace(path, second, "remove");
  assert.deepEqual(await readWorkspaceChoices(path), { addresses: [], selected: "local" });
  await selectWorkspace(path, "local", "remove");
  assert.equal((await readWorkspaceChoices(path)).selected, "local");
});

test("host appearance mirrors only light/dark/system and never drops the close preference", async t => {
  const root = await mkdtemp(join((await import("node:os")).tmpdir(), "af-appearance-preference-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "desktop-preferences.json");
  assert.equal(await readAppearance(path), null, "no saved choice means the host default");
  for (const invalid of ["warm", "minimal", "", null, {}, ["dark"], new String("dark")]) {
    assert.equal(normalizeAppearance(invalid), null, String(invalid));
    await assert.rejects(saveAppearance(path, invalid), /外观无效/);
  }
  await saveCloseMode(path, "tray");
  // Concurrent saves of different keys are serialized, so both survive.
  await Promise.all([saveAppearance(path, "dark"), saveCloseMode(path, "quit")]);
  console.log("saved desktop preferences:", await readFile(path, "utf8"));
  assert.equal(await readAppearance(path), "dark");
  assert.equal(await readCloseMode(path), "quit");
  await saveAppearance(path, "system");
  assert.equal(await readAppearance(path), "system");
  assert.equal(await readCloseMode(path), "quit", "appearance writes keep the close choice");
  await writeFile(path, JSON.stringify({ closeMode: "tray", appearance: "warm" }));
  assert.equal(await readAppearance(path), null, "retired theme ids are rejected, not migrated");
  assert.equal(await readCloseMode(path), "tray");
  // Update channel: missing or unknown means stable; it survives and keeps the other choices.
  assert.equal(await readUpdateChannel(path), "stable");
  for (const invalid of ["nightly", "Beta", "", null, {}, ["beta"]]) await assert.rejects(saveUpdateChannel(path, invalid), /更新渠道无效/);
  await Promise.all([saveUpdateChannel(path, "beta"), saveLanguage(path, "en")]);
  await saveCloseMode(path, "quit");
  console.log("saved desktop preferences with channel:", await readFile(path, "utf8"));
  assert.equal(await readUpdateChannel(path), "beta", "later writes of other keys keep the channel");
  assert.equal(await readLanguage(path), "en"); assert.equal(await readCloseMode(path), "quit");
  await writeFile(path, JSON.stringify({ updateChannel: "nightly" }));
  assert.equal(await readUpdateChannel(path), "stable", "an unknown saved channel falls back to stable");
  const main = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  assert.match(main, /ipcMain\.handle\("desktop:appearance:set", \(event, value\) => \{\n    if \(event\.sender !== contents \|\| event\.senderFrame !== contents\.mainFrame \|\| !isConsoleURL/);
  assert.match(main, /nativeTheme\.themeSource = appearance;/);
  assert.match(main, /backgroundColor: appearanceBackground\(\),/);
});

test("desktop new-conversation action uses the Graphite secondary titlebar icon button", async () => {
  const source = await readFile(new URL("../web/communication.js", import.meta.url), "utf8");
  const css = await readPresentation();
  assert.match(source, /class="header-icon-action create-icon" data-new-chat aria-label=".*发起沟通.*" title=".*发起沟通.*"><\/button>/);
  assert.match(css, /\.communication-page-header \{[^}]*height:var\(--header-h\)/);
});

test("tray restore suppresses only navigation focus until the next interaction", async () => {
  const source = await readFile(new URL("../apps/electron/preload.cjs", import.meta.url), "utf8");
  const handlers = new Map(), dom = new Map(); let exposed;
  const fixture = (mainFrame = true, origin = "http://127.0.0.1:4310") => {
    handlers.clear(); dom.clear();
    const document = { activeElement: null, addEventListener: (name, callback) => dom.set(name, callback) };
    const window = { addEventListener: (name, callback) => dom.set(name, callback) };
    vm.runInNewContext(source, { process: { isMainFrame: mainFrame }, location: { origin }, document, window,
      require: () => ({ ipcRenderer: { on: (name, callback) => handlers.set(name, callback), invoke() {}, sendSync: () => null }, contextBridge: { exposeInMainWorld: (_name, value) => { exposed = value; } } }) });
    return document;
  };
  const document = fixture();
  assert.deepEqual(Object.keys(exposed).sort(), ["checkAppUpdate", "copyWorkspacePath", "downloadAppUpdate", "getAppUpdateState", "getCliInstallation", "getPreferences", "getServiceStatus", "installAppUpdate", "installCli", "locale", "onAppUpdate", "onNoticeFallback", "openExternalWorkspace", "openNotice", "openNotificationSettings", "openWorkspaceDirectory", "respondToAppUpdate", "searchShortcuts", "setAppUpdateChannel", "setAppearance", "setAutomaticUpdates", "setCloseMode", "setLanguage", "setResidentService", "setSearchShortcuts", "workspaceChoices", "workspaceHealth"]);
  const attributes = new Map(), navigation = { matches: selector => selector === ".nav-item", setAttribute: (key, value) => attributes.set(key, value), removeAttribute: key => attributes.delete(key), blur: () => assert.fail("must not move focus") };
  const restore = handlers.get("desktop:tray-restore"), marked = () => attributes.has("data-desktop-restored-focus");
  document.activeElement = navigation;
  restore(); restore(); assert.equal(marked(), true); assert.equal(document.activeElement, navigation);
  dom.get("keydown")({ key: "Shift" }); assert.equal(marked(), true);
  for (const key of ["Tab", "Enter", "ArrowDown", " "]) {
    restore(); dom.get("keydown")({ key }); assert.equal(marked(), false, key);
  }
  restore(); dom.get("pointerdown")(); assert.equal(marked(), false);
  restore(); dom.get("focusout")({ target: navigation }); assert.equal(marked(), false);
  document.activeElement = { matches: () => false, value: "draft", selectionStart: 2, selectionEnd: 4, blur: () => assert.fail("text field must retain focus") };
  restore(); assert.equal(marked(), false); assert.equal(document.activeElement.value, "draft"); assert.equal(document.activeElement.selectionStart, 2); assert.equal(document.activeElement.selectionEnd, 4);
  document.activeElement = null; restore();
  fixture(false); assert.equal(handlers.size, 0); assert.equal(dom.size, 0);
  fixture(true, "https://example.com"); assert.equal(handlers.size, 0); assert.equal(dom.size, 0);
  const css = await readPresentation();
  assert.match(css, /:focus-visible \{ outline:2px solid var\(--focus\)/);
  assert.match(css, /\.nav-item\[data-desktop-restored-focus\]:focus-visible \{ outline:none; \}/);
  const main = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  assert.match(sourceWording(main), /label: "打开 Baton", click: showWindowFromTray/);
  const calls = [], host = { window: { isDestroyed: () => false, webContents: { send: (...args) => calls.push(args) } }, showWindow: () => calls.push("show") };
  const restoreHost = vm.runInNewContext(`${main.slice(main.indexOf("function showWindowFromTray()"), main.indexOf("function ensureTray()"))}\nshowWindowFromTray`, host);
  restoreHost(); assert.deepEqual(calls, [["desktop:tray-restore"], "show"], "notify before showing the window");
  host.window.isDestroyed = () => true; restoreHost(); assert.equal(calls.length, 2);
  host.window = null; restoreHost(); assert.equal(calls.length, 2);
});

test("first-close controller cancels, deduplicates, saves before action and keeps failures visible", async () => {
  const source = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  const controller = source.slice(source.indexOf("async function closeWindow()"), source.indexOf("function installMenu()"));
  const fixture = (show, fail = false, phoneEnabled = false) => {
    const calls = [], context = { $t, existsSync: () => phoneEnabled, join: (...parts) => parts.join("/"), controlRoot: "/test", savingCloseMode: false, closingPrompt: false, quitting: false, closeMode: null, window: {}, BrowserWindow: function BrowserWindow() {},
      appDialog: show, diagnostic() {}, diagnostics: () => ({ status: () => ({ filePath: "/test/log" }) }),
      showWindow: () => calls.push("visible"), changeCloseMode: async mode => { calls.push(`save:${mode}`); if (fail) throw new Error("write failed"); context.closeMode = mode; },
      applyCloseMode: () => calls.push(`apply:${context.closeMode}`) };
    return { calls, context, close: vm.runInNewContext(`${controller}\ncloseWindow`, context) };
  };
  for (const response of [0, 1]) {
    const f = fixture(async () => response); await f.close();
    assert.deepEqual(f.calls, [`save:${response === 0 ? 'quit' : 'tray'}`, `apply:${response === 0 ? 'quit' : 'tray'}`]);
  }
  const phone = fixture(() => assert.fail('phone-enabled window should go directly to tray'), false, true);
  await phone.close(); assert.deepEqual(phone.calls, ['apply:null']);
  let answer, questions = 0;
  const cancel = fixture(() => { questions++; return new Promise(resolve => { answer = resolve; }); });
  const closing = cancel.close(); await cancel.close(); assert.equal(questions, 1);
  answer(2); await closing;
  assert.deepEqual(cancel.calls, []); assert.equal(cancel.context.closeMode, null); assert.equal(cancel.context.closingPrompt, false);
  const failed = fixture(async () => 1, true); await failed.close();
  assert.deepEqual(failed.calls, ['save:tray', 'visible']); assert.equal(failed.context.closeMode, null);
});

test("packaged acceptance follows dynamic staffing and direct task actions", async () => {
  const source = await readFile(new URL("../scripts/test-packaged-electron.mjs", import.meta.url), "utf8");
  assert.match(source, /nextAgentId:[^\n]*roster\.find/);
  assert.match(source, /assert\.deepEqual\(workspace\.run\.task\.nodeAssignments, \{\}\)/);
  assert.match(source, /trace\.agentId === worker\.agent\.id/);
  assert.doesNotMatch(source, /nodeAssignment_packaged_verify/);
  assert.match(source, /manager conclusion is a normal collaboration message/);
  const archive = source.slice(source.indexOf('data-task-chip="archived"'));
  assert.ok(archive.includes('data-unarchive-task='));
  assert.doesNotMatch(archive, /的更多操作/);
});

test("Electron accepts only its owned credential-free Console origin", () => {
  const owned = "http://127.0.0.1:51983";
  assert.equal(isConsoleURL(`${owned}/tasks?q=1`, owned), true);
  for (const url of ["http://127.0.0.1:4310", "http://localhost:51983", "http://127.0.0.1.evil:51983", "file:///etc/passwd", "javascript:alert(1)", "http://user:pass@127.0.0.1:51983"]) assert.equal(isConsoleURL(url, owned), false);
  assert.equal(isExternalURL("https://example.com", owned), true);
  assert.equal(isExternalURL("file:///tmp/a", owned), false);
});
test("the Console may write but never read the clipboard; every other permission stays denied", async t => {
  const owned = "http://127.0.0.1:51983";
  // Copy buttons call navigator.clipboard.writeText; denying it surfaced "Write permission denied".
  assert.equal(allowsConsolePermission("clipboard-sanitized-write", owned, owned), true);
  assert.equal(allowsConsolePermission("clipboard-sanitized-write", `${owned}/runs/run_one`, owned), true);
  for (const [permission, origin] of [["clipboard-read", owned], ["notifications", owned], ["media", owned], ["clipboard-sanitized-write", "https://example.com"], ["clipboard-sanitized-write", "http://127.0.0.1:4310"], ["clipboard-sanitized-write", undefined], ["clipboard-sanitized-write", owned + "@evil"]]) {
    assert.equal(allowsConsolePermission(permission, origin, owned), false, `${permission} from ${origin}`);
  }
  assert.equal(allowsConsolePermission("clipboard-sanitized-write", owned, null), false, "nothing is granted before the service origin is known");
  const main = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  assert.match(main, /setPermissionRequestHandler\(\(_contents, permission, callback, details\) => callback\(allowsConsolePermission\(permission, details\?\.requestingUrl, controlOrigin\)\)\)/);
  assert.match(main, /setPermissionCheckHandler\(\(_contents, permission, requestingOrigin\) => allowsConsolePermission\(permission, requestingOrigin, controlOrigin\)\)/);
  t.diagnostic("only clipboard-sanitized-write from the owned console origin is granted");
});
test("Electron health rejects wrong services and network errors", async () => {
  const owned = "http://127.0.0.1:51983", id = "owned-instance";
  assert.equal(await health(owned, id, async () => ({ ok: true, json: async () => ({ service: "baton-control-plane", instanceId: id }) })), true);
  assert.equal(await health(owned, id, async () => ({ ok: true, json: async () => ({ service: "baton-control-plane", instanceId: "another" }) })), false);
  assert.equal(await health(owned, id, async () => ({ ok: true, json: async () => ({ service: "other", instanceId: id }) })), false);
  assert.equal(await health(owned, id, async () => { throw new Error("offline"); }), false);
});
test("Electron preferences IPC rejects other windows, subframes and non-General routes", () => {
  const owned = "http://127.0.0.1:51983";
  const mainFrame = { url: `${owned}/settings/general` }, contents = { mainFrame };
  assert.equal(isPreferencesSender({ sender: contents, senderFrame: mainFrame }, contents, owned), true);
  assert.equal(isPreferencesSender({ sender: {}, senderFrame: mainFrame }, contents, owned), false);
  assert.equal(isPreferencesSender({ sender: contents, senderFrame: { ...mainFrame } }, contents, owned), false);
  for (const url of ["https://evil.test/settings/general", "http://localhost:4310/settings/general", "http://u:p@127.0.0.1:4310/settings/general", "http://127.0.0.1:4310/login", "http://127.0.0.1:4310/settings", "http://127.0.0.1:4310/settings/appearance", "file:///settings/general", "data:text/html,test"]) {
    mainFrame.url = url;
    assert.equal(isPreferencesSender({ sender: contents, senderFrame: mainFrame }, contents, owned), false, url);
  }
});
test("Electron renderer has no Node and only closed preference/CLI/workspace/update methods", async () => {
  const source = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  assert.match(source, /nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true/);
  assert.doesNotMatch(source, /createStore/);
  assert.equal((source.match(/ipcMain\.handle\(/g) || []).length, 21);
  // The update channel is settings → updates only, like the other update commands.
  assert.match(source, /ipcMain\.handle\('desktop:updates:channel', \(event, \.\.\.args\) => \{\n\s+if \(args\.length !== 1 \|\| connecting \|\| !isUpdateSender\(event,contents,controlOrigin\)/);
  assert.match(source, /ipcMain\.handle\('desktop:updates:automatic', \(event, \.\.\.args\) => \{\n\s+if \(args\.length !== 1 \|\| connecting \|\| !isUpdateSender\(event,contents,controlOrigin\)/);
  assert.equal((source.match(/ipcMain\.on\(/g) || []).length, 2, "locale and shortcut snapshots are read synchronously");
  assert.equal((source.match(/isPreferencesSender\(event, contents, controlOrigin\)/g) || []).length, 4);
  // The local service status and resident switch are available only in workspace settings.
  assert.match(source, /ipcMain\.handle\("desktop:service:status", event => \{\n\s+if \(!isWorkspaceSender\(event, contents, controlOrigin\)\)/);
  assert.match(source, /ipcMain\.handle\("desktop:service:resident", \(event, value\) => \{\n\s+if \(!isWorkspaceSender\(event, contents, controlOrigin\) \|\| process\.platform !== "darwin"\)/);
  assert.equal((source.match(/isCliSender\(event, contents, controlOrigin\)/g) || []).length, 3);
  const preload = await readFile(new URL("../apps/electron/preload.cjs", import.meta.url), "utf8");
  assert.match(preload, /process.isMainFrame && \/\^http:/);
  assert.match(preload, /getPreferences: \(\) => ipcRenderer.invoke\("desktop:preferences:get"\)/);
  assert.match(preload, /setCloseMode: \(mode\) => ipcRenderer.invoke\("desktop:preferences:set", mode\)/);
  assert.equal((preload.match(/ipcRenderer\.invoke\(/g) || []).length, 23);
  assert.match(source, /isSettingsSender\(event,contents,controlOrigin,'\/settings\/notifications'\)/);
  assert.match(source, /requireLoginPage\(event\)/);
  assert.match(preload, /getServiceStatus: \(\) => ipcRenderer.invoke\("desktop:service:status"\)/);
  assert.match(preload, /setResidentService: \(resident\) => ipcRenderer.invoke\("desktop:service:resident", resident\)/);
  assert.match(preload, /setAppUpdateChannel: \(channel\) => ipcRenderer.invoke\("desktop:updates:channel", channel\)/);
  assert.match(preload, /setAutomaticUpdates: \(enabled\) => ipcRenderer.invoke\("desktop:updates:automatic", enabled\)/);
  assert.equal((preload.match(/ipcRenderer\.sendSync\(/g) || []).length, 1);
  assert.match(preload, /searchShortcuts: readSnapshot\("desktop:search-shortcuts:get"\)/);
  assert.match(preload, /locale: readSnapshot\("desktop:locale:get"\)/);
  assert.match(preload, /setLanguage: \(language\) => ipcRenderer.invoke\("desktop:language:set", language\)/);
  assert.match(preload, /getCliInstallation: \(\) => ipcRenderer.invoke\("desktop:cli:status"\)/);
  assert.match(preload, /installCli: \(\) => ipcRenderer.invoke\("desktop:cli:install"\)/);
  assert.match(source, /args.length \|\| !isCliSender/);
  assert.match(source, /await confirmCliInstallation\(\{ BrowserWindow, parent: window, status, signal: shellEnvironmentAbort.signal, backgroundColor: appearanceBackground\(\) \}\)/);
  assert.doesNotMatch(preload, /node:|send:|invoke:|require\("(?:fs|child_process)"/);
  assert.doesNotMatch(source, /\bdialog\.(?:showMessageBox|showErrorBox|showOpenDialog|showSaveDialog)/, "no system dialogs remain in the desktop host");
  assert.match(sourceWording(source), /buttons: \["退出程序", "保留在菜单栏", "取消"\], defaultIndex: 2, cancelIndex: 2/);
  assert.match(source, /child\?\.kill\(\)/);
  assert.match(source, /requestSingleInstanceLock/);
  assert.match(source, /setUserAgent\(.*BatonDesktop\/1/);
  assert.doesNotMatch(source, /insertCSS/, 'shared styles are served with HTML, never injected after load');
  const server = await readFile(new URL("../server/index.mjs", import.meta.url), "utf8");
  assert.match(server, /baton-desktop-style/);
  assert.match(server, /if \(extension !== "\.html"\) return content/);
  assert.doesNotMatch(server, /user-agent|PUBLIC_ORIGIN/);
  assert.ok(server.indexOf("auth.guard") < server.indexOf("await serveStatic"));
  const web = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(web, /compact.css/);
});
test('CLI host bridge requires isolated host consent, rejects arguments/navigation and serializes writes', async () => {
  const source = await readFile(new URL('../apps/electron/main.mjs', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf("  ipcMain.handle('desktop:cli:status'"), source.indexOf('  // Presentation only:'));
  const handlers = new Map(); let writes = 0, allowed = true, accepted = false, answer;
  const status = { canInstall: true, installed: false, commandPath: '/fixture/bin/baton', profilePaths: ['/fixture/.zshrc'] };
  const context = { $t, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, isCliSender: () => allowed,
    contents: {}, controlOrigin: "http://127.0.0.1:51983", quitting: false, installingCli: false, window: {}, BrowserWindow() {}, shellEnvironmentAbort: new AbortController(), diagnostic() {}, cliUnavailable() {}, appearanceBackground: () => "#ffffff",
    cliInstallation: () => ({ status: async () => status, install: async paths => { assert.equal(JSON.stringify(paths), JSON.stringify(status.profilePaths)); writes++; return { ...status, installed: true }; } }),
    confirmCliInstallation: async () => answer ? new Promise(resolve => { answer.resolve = resolve; }) : accepted };
  vm.runInNewContext(code, context);
  const install = handlers.get('desktop:cli:install'), read = handlers.get('desktop:cli:status');
  assert.equal((await install({})).cancelled, true); assert.equal(writes, 0);
  accepted = true; assert.equal((await install({})).installed, true); assert.equal(writes, 1);
  for (const fn of [read, install]) await assert.rejects(fn({}, '/arbitrary/path'), /仅允许/);
  allowed = false; for (const fn of [read, install]) await assert.rejects(fn({}), /仅允许/);
  allowed = true; answer = {}; const pending = install({});
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(install({}), /正在进行/);
  allowed = false; answer.resolve(true); await pending;
  assert.equal(writes, 1, 'navigation while consent is open prevents writes');
});

test('CLI confirmation accepts only exact local main-frame choices and cancels on close or abort', async () => {
  const fixture = () => {
    const parent = new EventEmitter(); parent.isDestroyed = () => false;
    const signal = new AbortController(); let child, request;
    class BrowserWindow extends EventEmitter {
      constructor(options) {
        super(); child = this; this.options = options; this.destroyed = false;
        this.webContents = new EventEmitter();
        this.webContents.mainFrame = { url: "" };
        this.webContents.session = { setPermissionRequestHandler(callback) { this.permissions = callback; }, setPermissionCheckHandler(callback) { this.check = callback; }, webRequest: { onBeforeRequest(callback) { request = callback; } } };
        this.webContents.setWindowOpenHandler = callback => { this.openWindow = callback; };
      }
      isDestroyed() { return this.destroyed; }
      destroy() { this.destroyed = true; this.emit('closed'); }
      async loadFile(path, { search }) { this.path = path; this.url = new URL(`file://${path}`); this.url.search = search; this.webContents.mainFrame.url = this.url.href; }
      show() { this.visible = true; }
      focus() { this.focused = true; }
    }
    const status = { commandPath: '/fixture/名字 <x>/baton', profilePaths: ['/fixture/.zshrc'] };
    const pending = confirmCliInstallation({ BrowserWindow, parent, status, signal: signal.signal });
    const choose = (hash, main = true, base = child.url) => {
      const url = new URL(base); url.hash = hash;
      child.webContents.mainFrame.url = url.href;
      child.webContents.emit('did-navigate-in-page', {}, url.href, main);
    };
    return { child, pending, signal, choose, parent, request: (url) => { let result; request({ url }, value => { result = value; }); return result; } };
  };
  const accepted = fixture();
  assert.equal(accepted.child.options.modal, true);
  assert.equal(accepted.child.options.webPreferences.sandbox, true);
  assert.equal(accepted.child.options.webPreferences.nodeIntegration, false);
  assert.equal(accepted.child.options.webPreferences.preload, undefined);
  assert.deepEqual(accepted.child.openWindow({ url: 'https://example.com' }), { action: 'deny' });
  assert.equal(accepted.request('https://example.com').cancel, true);
  assert.equal(accepted.request(new URL('../compact.css', accepted.child.url).href).cancel, true);
  assert.equal(accepted.request(new URL('./compact.css', accepted.child.url).href).cancel, false);
  accepted.choose('install', false); assert.equal(accepted.child.destroyed, false);
  accepted.choose('install', true, 'file:///arbitrary/cli-confirmation.html'); assert.equal(accepted.child.destroyed, false);
  accepted.choose('other'); assert.equal(accepted.child.destroyed, false);
  accepted.choose('install'); assert.equal(await accepted.pending, true);
  for (const action of [f => f.choose('cancel'), f => f.child.destroy(), f => f.signal.abort(), f => f.parent.emit('closed')]) {
    const cancelled = fixture(); action(cancelled); assert.equal(await cancelled.pending, false);
  }
  const html = await readFile(new URL('../apps/electron/cli-confirmation.html', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../apps/electron/cli-confirmation.js', import.meta.url), 'utf8');
  assert.match(html, /data-choice="cancel" autofocus/);
  assert.match(html, /connect-src 'none'/);
  assert.match(renderer, /textContent = path/);
  assert.doesNotMatch(renderer, /innerHTML|ipcRenderer|fetch\(/);
});
test('app dialog accepts only exact local main-frame choices, sizes to content and cancels on close or abort', async () => {
  const { showAppDialog } = await import('../apps/electron/app-dialog.mjs');
  const fixture = ({ measured = 320, remeasured, parentHeight = 800, workArea } = {}) => {
    const parent = new EventEmitter(); parent.isDestroyed = () => false; parent.getContentSize = () => [1280, parentHeight];
    const signal = new AbortController(); let child, request, measurements = 0;
    class BrowserWindow extends EventEmitter {
      constructor(options) {
        super(); child = this; this.options = options; this.destroyed = false; this.sizes = [];
        this.webContents = new EventEmitter();
        this.webContents.mainFrame = { url: "" };
        this.webContents.session = { setPermissionRequestHandler(callback) { this.permissions = callback; }, setPermissionCheckHandler(callback) { this.check = callback; }, webRequest: { onBeforeRequest(callback) { request = callback; } } };
        this.webContents.setWindowOpenHandler = callback => { this.openWindow = callback; };
        this.webContents.executeJavaScript = async () => { measurements += 1; return measurements > 1 && remeasured !== undefined ? remeasured : measured; };
      }
      isDestroyed() { return this.destroyed; }
      destroy() { this.destroyed = true; this.emit('closed'); }
      setContentSize(width, height) { this.sizes.push([width, height]); }
      async loadFile(path, { search }) { this.path = path; this.url = new URL(`file://${path}`); this.url.search = search; this.webContents.mainFrame.url = this.url.href; }
      show() { this.visible = true; }
      focus() { this.focused = true; }
    }
    const pending = showAppDialog({ BrowserWindow, parent, kind: 'error', title: '无法连接 Baton', message: '无法连接本机服务。', detail: '日志：/fixture/log.jsonl', buttons: ['重试', '关闭'], defaultIndex: 0, cancelIndex: 1, signal: signal.signal, workAreaHeight: workArea ? () => workArea : undefined });
    const choose = (hash, main = true, base = child.url) => {
      const url = new URL(base); url.hash = hash;
      child.webContents.mainFrame.url = url.href;
      child.webContents.emit('did-navigate-in-page', {}, url.href, main);
    };
    return { child, pending, signal, choose, parent, request: (url) => { let result; request({ url }, value => { result = value; }); return result; } };
  };
  const picked = fixture();
  assert.equal(picked.child.options.modal, true);
  assert.equal(picked.child.options.resizable, false);
  assert.equal(picked.child.options.webPreferences.sandbox, true);
  assert.equal(picked.child.options.webPreferences.nodeIntegration, false);
  assert.equal(picked.child.options.webPreferences.preload, undefined);
  assert.deepEqual(picked.child.openWindow({ url: 'https://example.com' }), { action: 'deny' });
  assert.equal(picked.request('https://example.com').cancel, true);
  assert.equal(picked.request(new URL('../compact.css', picked.child.url).href).cancel, true);
  assert.equal(picked.request(new URL('./app-dialog.css', picked.child.url).href).cancel, false);
  assert.equal(picked.request(new URL('./compact.css', picked.child.url).href).cancel, false);
  for (const path of ['../../web/tokens.css','../../web/icons/application-ui.png']) assert.equal(picked.request(new URL(path,picked.child.url).href).cancel,false);
  picked.choose('choice-0', false); assert.equal(picked.child.destroyed, false);
  picked.choose('choice-0', true, 'file:///arbitrary/app-dialog.html'); assert.equal(picked.child.destroyed, false);
  picked.choose('choice-9'); assert.equal(picked.child.destroyed, false, 'out-of-range choice is ignored');
  picked.choose('other'); assert.equal(picked.child.destroyed, false);
  picked.choose('choice-0'); assert.equal(await picked.pending, 0);
  for (const action of [f => f.choose('choice-1'), f => f.child.destroy(), f => f.signal.abort(), f => f.parent.emit('closed')]) {
    const cancelled = fixture(); action(cancelled); assert.equal(await cancelled.pending, 1, 'cancel paths resolve the cancel index');
  }
  const sized = fixture({ measured: 300 });
  sized.child.emit('ready-to-show');
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sized.child.sizes, [[480, 300]]); assert.equal(sized.child.visible, true);
  sized.child.destroy(); await sized.pending;
  const tall = fixture({ measured: 9999, parentHeight: 800 });
  tall.child.emit('ready-to-show');
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tall.child.sizes, [[480, 9999]], 'no parent-ratio cap: the window follows the measured content');
  tall.child.destroy(); await tall.pending;
  const floored = fixture({ measured: 40 });
  floored.child.emit('ready-to-show');
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(floored.child.sizes, [[480, 148]], 'height keeps a readable floor');
  floored.child.destroy(); await floored.pending;
  const widened = fixture({ measured: 9999, remeasured: 300, workArea: 500 });
  widened.child.emit('ready-to-show');
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(widened.child.sizes, [[720, 436], [720, 300]], 'too tall for the work area: widen to min(parent-48, 720), re-measure, then size to content');
  assert.equal(widened.child.visible, true);
  widened.child.destroy(); await widened.pending;
  const ceiling = fixture({ measured: 9999, remeasured: 9999, workArea: 500 });
  ceiling.child.emit('ready-to-show');
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ceiling.child.sizes, [[720, 436], [720, 436]], 'the only ceiling is the work area minus margin, never a parent ratio');
  ceiling.child.destroy(); await ceiling.pending;
  const html = await readFile(new URL('../apps/electron/app-dialog.html', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../apps/electron/app-dialog.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../apps/electron/app-dialog.css', import.meta.url), 'utf8');
  assert.match(html, /connect-src 'none'/);
  assert.match(styles, /html, body \{ overflow:hidden; \}/);
  assert.match(renderer, /textContent = label/);
  assert.match(renderer, /location\.hash = `choice-\$\{cancelIndex\}`/);
  assert.doesNotMatch(renderer, /innerHTML|ipcRenderer|fetch\(/);
  const module = await readFile(new URL('../apps/electron/app-dialog.mjs', import.meta.url), 'utf8');
  assert.match(module, /Math\.max\(document\.documentElement\.scrollHeight, document\.body\.scrollHeight\)/);
  const main = await readFile(new URL('../apps/electron/main.mjs', import.meta.url), 'utf8');
  assert.equal((main.match(/appDialog\(\{/g) || []).length, 11, 'external certificate confirmation, system dialog scenes, notification draft protection, About, configuration cutover refusal, legacy refusal and storage relocation errors use the shared app dialog');
  assert.match(main, /需要先搬迁实例数据/);
  assert.doesNotMatch(main, /role:\s*["']about["']/, 'the macOS menu no longer triggers the system About panel');
  assert.match(main, /关于 Baton/);
  assert.match(main, /showAboutDialog/);
});

test('Web confirmation flows use the in-app dialog, never native dialogs', async () => {
  for (const file of ['../web/app.js', '../web/settings.mjs', '../web/communication.js', '../web/marketplace.mjs', '../web/login.js', '../web/setup.js']) {
    const source = file === '../web/app.js' ? await readRendererSource() : await readFile(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?<![\w$.-])(?:window\.)?(?:confirm|alert|prompt)\(/, `${file} must not call native dialogs`);
  }
  const app = sourceWording(await readRendererSource());
  assert.match(app, /function confirmDialog\(\{ title, message, confirmLabel = "确认", danger = false \}\)/);
  assert.match(app, /openModal, closeModal, confirmDialog,/);
  assert.match(app, /confirmDialog\(\{ title: "删除工作流"/);
  assert.match(app, /confirmDialog\(\{ title: "归档任务"/);
  const settings = sourceWording(await readFile(new URL('../web/settings.mjs', import.meta.url), 'utf8'));
  assert.doesNotMatch(settings, /仓库访问|git-credentials/);
  const shared = await readRendererStyles();
  assert.match(shared, /\.modal\.confirm-dialog \{[^}]*overflow:hidden/);
  const desktop = await readPresentation();
  assert.match(desktop, /\.modal\.confirm-dialog/);
});

test("Electron workbench stays host-only and preserves the narrow fallback", async () => {
  const css = await readPresentation();
  assert.match(css, /--desktop-density:compact/);
  assert.match(css, /--desktop-presentation:workbench/);
  assert.match(css, /\.table th \{[^}]*background:var\(--bg-canvas\)/);
  assert.doesNotMatch(css, /#run-workspace \.(?:workspace-grid|role-nav)\b/);
  assert.match(css, /@media \(max-width:1000px\) \{[\s\S]*\.sidebar \{ width:60px/);
  assert.match(css, /Shared by every renderer/);
});
test("directory cards and chat identities share Graphite tokens and bounded responsive layouts", async () => {
  const css = await readPresentation();
  assert.match(css, /#workflows-grid \{ display:grid; grid-template-columns:repeat\(auto-fill,minmax\(min\(360px,100%\),1fr\)\)/);
  assert.match(css, /\.workflow-directory-card:hover \{ border-color:var\(--border-strong\)/);
  assert.match(css, /\.flow-mini-node\[data-type="condition"\] \{[^}]*background:var\(--st-planning-bg\)/);
  assert.match(css, /\.role-directory-row:hover \{ background:var\(--bg-hover\)/);
  assert.match(css, /\.team-row-status\[data-status="active"\]::before \{ background:var\(--st-done\)/);
  assert.match(css, /\.communication-message-avatar \{[^}]*width:28px; height:28px/);
  assert.match(css, /\.communication-day-divider::before,\.communication-day-divider::after \{[^}]*background:var\(--border-subtle\)/);
});

test("Electron reduces chrome spacing without shrinking reading text or scaling pages", async () => {
  const css = await readPresentation();
  assert.match(css, /--desktop-sidebar-width:232px/);
  assert.match(css, /\.main-content \{[^}]*width:calc\(100% - var\(--desktop-sidebar-width\)\);[^}]*padding:0/);
  assert.match(css, /\.topbar \{[^}]*height:var\(--header-h\); min-height:var\(--header-h\)/);
  assert.match(css, /#run-workspace \.workspace-summary \{[^}]*height:var\(--header-h\); min-height:var\(--header-h\)/);
  assert.match(css, /\.table td \{ padding:8px 10px;[^}]*font-size:13px/);
  assert.match(css, /\.table \{ min-width:820px/);
  assert.match(css, /\.table \.col-actions \{ width:14%/);
  assert.match(css, /\.table-actions \{ flex-wrap:wrap; gap:4px/);
  assert.match(css, /\.role-directory-row \{[^}]*padding:0 16px 0 var\(--pad-page\)/);
  assert.match(css, /body \{[^}]*font:var\(--fs-body\)\/var\(--lh-body\)/);
  assert.match(css, /\.communication-body \{[^}]*font-size:var\(--fs-body\); line-height:var\(--lh-body\)/, "chat records use the 13/20 body size, one step under the old 14/22");
  assert.match(css, /#run-workspace \.collaboration-row \.collaboration-content \{[^}]*font-size:var\(--fs-body\); line-height:var\(--lh-body\)/, "task collaboration records match the chat body size");
  assert.doesNotMatch(css, /(?:zoom|font-size-adjust)\s*:|transform\s*:\s*scale|\.markdown-preview[^}]*font-size/);
  assert.match(css, /@media \(max-width:760px\) \{\s*\.communication-layout \{ grid-template-columns:minmax\(0,1fr\); height:auto; min-height:0/);
  assert.match(css, /@media \(max-width:760px\), \(max-height:620px\) \{\s*\.collaboration-row \{ grid-template-columns:minmax\(0,1fr\); gap:4px/);
  const shared = await readRendererStyles();
  assert.match(shared, /#run-workspace \.markdown-preview \{ font-size:14px/);
  assert.match(shared, /#run-workspace \.console-main \{ flex:1; min-height:0;/);
});

test('application branding preserves the master and separates UI, inset Dock and native menu-bar assets', async () => {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  assert.equal(manifest.build.mac.icon, 'apps/electron/application.icns');
  const png = await readFile(new URL('web/icons/application.png', root));
  const icns = await readFile(new URL('apps/electron/application.icns', root));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 1254);
  assert.equal(png.readUInt32BE(20), 1254);
  assert.equal(createHash('sha256').update(png).digest('hex'), '1f6d6b6d0f13a1ac43b725b6179c2ec1b16bcf96153b922f9d8f0e22dfeaf9a8', 'do not redraw or overwrite the operator-supplied mark');
  assert.equal(icns.subarray(0, 4).toString(), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  const html = await readFile(new URL('web/index.html', root), 'utf8');
  assert.match(html, /class="application-icon" src="\/icons\/application-ui.png"/);
  assert.doesNotMatch(html, /class="brand-mark"/);
  const host = await readFile(new URL('apps/electron/main.mjs', root), 'utf8');
  assert.match(host, /app\.dock\?\.setIcon\(join\(sourceRoot, 'web\/icons\/application-dock.png'\)\)/);
  assert.match(host, /nativeImage\.createFromPath\(join\(sourceRoot, 'web\/icons\/trayTemplate.png'\)\)/);
  assert.match(host, /image\.setTemplateImage\(true\)/);
  for (const [file, size] of [['application-ui.png',1024],['application-dock.png',1024],['trayTemplate.png',18],['trayTemplate@2x.png',36]]) {
    const asset = await readFile(new URL('web/icons/' + file, root));
    assert.equal(asset.readUInt32BE(16), size);
    assert.equal(asset.readUInt32BE(20), size);
  }
});

test('team and workflow actions live in the titlebar above separate filter rows', async () => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const css = await readPresentation();
  for (const [view, action] of [['teams', 'new-team'], ['workflows', 'new-workflow']]) {
    const section = html.match(new RegExp(`<section class="view" id="${view}-view">([\\s\\S]*?)<\\/section>`))[1];
    assert.match(section, /class="page-heading">[\s\S]*?<h2>/, 'semantic heading remains available');
    assert.match(section, new RegExp(`<div class="directory-toolbar"><input id="${view}-search"[^>]*type="search"`));
    assert.doesNotMatch(section, new RegExp(`data-action="${action}"`));
    const header = html.match(new RegExp(`<div id="${view}-header-actions"[^>]*data-header-view="${view}"[^>]*>([\\s\\S]*?)<\\/div>`))[1];
    assert.equal((header.match(new RegExp(`data-action="${action}"`, 'g')) || []).length, 1);
  }
  assert.match(css, /\.team-cards \{[^}]*border-top:0/);
  assert.doesNotMatch(css.match(/#workflows-grid \{[^}]+\}/)[0], /border-top:1px/);
});
test("Graphite tokens drive light, dark and system appearance from one sheet", async () => {
  const css = await readPresentation();
  const tokens = await readFile(new URL("../web/tokens.css",import.meta.url),"utf8");
  // One declaration per semantic token serves both appearances.
  for (const name of ["bg-canvas", "bg-sidebar", "bg-hover", "bg-active", "border", "text", "text-secondary", "accent", "st-running", "st-attention", "st-done", "st-failed", "live"]) {
    assert.match(tokens, new RegExp(`--${name}:light-dark\\(`), name);
  }
  assert.match(tokens, /html:root, html:root\[data-theme\] \{\n  color-scheme:light dark;/, "unset or system follows the host appearance");
  assert.match(tokens, /html:root\[data-theme="light"\] \{ color-scheme:light; \}/);
  assert.match(tokens, /html:root\[data-theme="dark"\] \{ color-scheme:dark; \}/);
  assert.doesNotMatch(css, /data-theme="(?:warm|minimal)"/, "retired themes have no rules");
  // Retired palette aliases must not return as another source of truth.
  for(const name of ['paper','ink','muted','line','selection-bg','lime']) assert.doesNotMatch(tokens,new RegExp(`--${name}:`));
  const components = css.slice(css.indexOf("/* The html anchor beats"));
  const literals = (components.match(/#[0-9a-f]{3,8}\b/gi) || []).filter(color => !/^#(?:fff|ffffff)$/i.test(color));
  console.log("component-layer hex literals outside tokens:", literals.length);
  assert.ok(literals.length <= 2, `component rules use tokens, found ${literals.join(", ")}`);
  for (const [name,value] of Object.entries({"header-h":48,"toolbar-h":44,"control-h":28,"control-h-sm":24,"row-h":38,"nav-h":28,"pad-page":24,"r-xs":4,"r-sm":6,"r-md":8,"r-lg":12})) assert.match(tokens,new RegExp(`--${name}:${value}px`),name);
  // Selection is a filled row everywhere; avatars are rounded squares.
  assert.match(css, /#run-workspace \.ws-tab\.active,#automations-root \.ws-tab\.active \{ background:var\(--bg-active\);/);
  assert.match(css, /\.settings-nav button\.active,\.settings-nav button\.active:hover \{ color:var\(--text\); background:var\(--bg-active\)/);
  assert.match(css, /\.collaboration-filters \.small-button\[aria-pressed="true"\]/);
  assert.match(css, /:is\(\.agent-card-avatar,[^)]*\.role-avatar[^)]*\) \{ border-radius:30%;/);
  // Records span the pane: fluid side padding, light dividers, no fixed reading cap.
  assert.match(css, /--pad-record:clamp\(16px,3vw,40px\)/);
  assert.match(css, /\.communication-messages \{ padding:8px var\(--pad-record\) 16px; \}/);
  assert.match(css, /\.communication-message \{ max-width:none; margin:0; padding:14px 0; border-bottom:1px solid var\(--border-subtle\); \}/);
  assert.match(css, /#run-workspace \.collaboration-panel \{ padding:0 var\(--pad-record\) 14px; \}/);
  // The green dot means "executing now"; an available employee carries no badge.
  assert.match(css, /\.member-running-dot \{ width:7px; height:7px; background:var\(--live\); \}/);
  assert.match(css, /\.agent-status\[data-status="active"\] \{ display:none; \}/);
});
test("Electron applies one component language to forms and short windows", async () => {
  const css = await readPresentation();
  assert.match(css, /\.modal-scroll \{ display:block; padding:2px; \}/);
  assert.match(css, /\.modal \.form-actions \{ margin:0; padding:10px 0 0/);
  assert.match(css, /\.modal\.workflow-detail-modal,\.modal\.workflow-editor-modal,\.modal\.team-config-modal \{ max-height:/, "long configuration dialogs are bounded by the viewport");
  assert.match(css, /\.check-option:has\(input:checked\) \{ border-color:var\(--border-strong\); background:var\(--bg-active\)/);
  assert.doesNotMatch(css, /\.manual-tab|#manual-view/);
  assert.match(css, /\.login-card \.submit \{[^}]*background:var\(--desktop-action\)/);
  assert.match(css, /\.user-card \{ flex-direction:column; align-items:center/);
  assert.match(css, /#run-workspace \.artifact-layout \{ flex:none; height:440px; min-height:440px/);
  assert.match(css, /#run-workspace \.log-meta \{ min-width:0; white-space:normal; font:11px/);
  assert.match(css, /#run-workspace \.console-tool-call \{ display:block/);
  const app = await readRendererSource();
  assert.match(app, /body\.className = "modal-scroll"/);
  assert.doesNotMatch(app, /data-task-more/);
  assert.match(app, /本机人类/);
  const shared = await readRendererStyles();
  assert.match(shared, /\.modal-scroll \{ display:contents/);
  assert.match(shared, /\.modal \{ position:relative; width:min\(560px,100%\); margin:auto;/);
  const baseModal = shared.match(/^\.modal \{[^}]+\}/m)[0];
  assert.doesNotMatch(baseModal, /max-height|overflow:auto/, "ordinary modals still size to content; form-specific bounds are verified in the UI acceptance");
  assert.match(shared, /\.modal-backdrop \{[^}]*overflow:auto/, "the backdrop carries extreme overflow at page level");
});
test("packaged Electron keeps mutable control-plane data outside its resources", async () => {
  const storage = desktopStoragePaths("/private/var/folders/baton-profile", { home: "/fixture-home" });
  assert.equal(storage.BATON_AUTH_DB_PATH, "/private/var/folders/baton-profile/auth.sqlite");
  assert.equal(storage.BATON_RUNTIME_CONFIG_ROOT, "/private/var/folders/baton-profile/runtime-configs");
  assert.equal(storage.BATON_WORKSPACE_ROOT, "/fixture-home/.baton/workspace");
  assert.equal(storage.BATON_DB_PATH, "/private/var/folders/baton-profile/sqlite/baton.sqlite");
  const environment = desktopControlPlaneEnvironment({ environment: { PATH: "/usr/bin", BATON_DB_PATH: "/existing/state.sqlite", BATON_RUNTIME_CONFIG_ROOT: "/existing/config", BATON_PUBLIC_ORIGIN: "https://unexpected.example", HOST: "0.0.0.0" }, storage, electronExecutable: "/Applications/Baton.app/Contents/MacOS/Baton", bootstrapToken: "a".repeat(64) });
  assert.equal(environment.PATH, "/usr/bin");
  assert.equal(environment.BATON_DB_PATH, storage.BATON_DB_PATH);
  assert.equal(environment.BATON_AUTH_DB_PATH, storage.BATON_AUTH_DB_PATH);
  assert.equal(environment.BATON_RUNTIME_CONFIG_ROOT, storage.BATON_RUNTIME_CONFIG_ROOT);
  assert.equal(environment.BATON_PUBLIC_ORIGIN, undefined);
  assert.equal(environment.HOST, "127.0.0.1");
  assert.equal(environment.BATON_DESKTOP_PORT, "0");
  assert.equal(environment.BATON_ELECTRON_NODE, "/Applications/Baton.app/Contents/MacOS/Baton");
  assert.equal(environment.BATON_BOOTSTRAP_TOKEN, "a".repeat(64));
  assert.throws(() => desktopStoragePaths("relative/profile"), /绝对路径/);
});
test("desktop data roots default under ~/.baton with per-instance isolation", () => {
  const home = "/private/var/fixture-home";
  assert.equal(resolveDesktopDataRoot({ packaged: true, env: {}, home }), "/private/var/fixture-home/.baton");
  assert.equal(resolveDesktopDataRoot({ packaged: false, env: {}, home }), "/private/var/fixture-home/.baton/desktop-dev");
  assert.equal(resolveDesktopDataRoot({ packaged: false, env: { BATON_DESKTOP_DATA_ROOT: "/isolated/e2e" }, home }), "/isolated/e2e");
  // The packaged instance never follows an inherited development override.
  assert.equal(resolveDesktopDataRoot({ packaged: true, env: { BATON_DESKTOP_DATA_ROOT: "/isolated/e2e" }, home }), "/private/var/fixture-home/.baton");
  assert.equal(legacyDesktopDataRoot({ packaged: true, userData: "/legacy/userData", env: {}, sourceRoot: "/repo" }), "/legacy/userData");
  assert.equal(legacyDesktopDataRoot({ packaged: false, env: {}, sourceRoot: "/repo" }), "/repo/.data/desktop-dev");
  assert.equal(legacyDesktopDataRoot({ packaged: false, env: { BATON_DESKTOP_DATA_ROOT: "/isolated/e2e" }, sourceRoot: "/repo" }), null);
  const storage = desktopStoragePaths(resolveDesktopDataRoot({ packaged: true, env: {}, home }), { home });
  assert.equal(storage.BATON_DB_PATH, "/private/var/fixture-home/.baton/sqlite/baton.sqlite");
  assert.equal(storage.BATON_WORKSPACE_ROOT, "/private/var/fixture-home/.baton/workspace");
});
test("macOS package configuration is local-only and contains the control plane", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.main, "apps/electron/main.mjs");
  assert.match(manifest.scripts["package:mac"], /--publish never/);
  assert.equal(manifest.scripts["desktop:install"], "node node_modules/electron/install.js");
  assert.equal(manifest.scripts["prepackage:mac"], "npm run desktop:install");
  assert.equal(manifest.scripts["predesktop:test"], "npm run desktop:install");
  assert.equal(manifest.scripts.postinstall, undefined, "server-only installation must not download the desktop runtime");
  assert.equal(manifest.build.appId, "com.baton.desktop");
  assert.equal(manifest.build.electronDist, "node_modules/electron/dist");
  assert.equal(manifest.build.asar, true);
  assert.equal(manifest.build.mac.identity, "-", "the full Beta bundle must be explicitly ad-hoc signed");
  for (const path of ["apps/electron/**/*", "server/**/*", "web/**/*", "client/**/*"]) assert.ok(manifest.build.files.includes(path));
  assert.ok(manifest.build.extraResources.some(item => item.from === "scripts/migrate-data-home.mjs"), "the one-time data migration script ships outside the asar");
  // electron-builder removes extraResources sources from app.asar; the daemon imports the layout from the archive,
  // and the external migration script reads it there too (tests/migrate-data-home.test.mjs, scripts/test-packaged-electron.mjs).
  assert.ok(!manifest.build.extraResources.some(item => item.from === "server/storage-layout.mjs"), "the storage layout stays inside app.asar for the daemon");
  const source = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  assert.match(source, /app\.isPackaged \? app\.getAppPath\(\) : sourceRoot/);
  assert.match(source, /fork\(join\(root, "server\/index\.mjs"\)/);
  assert.match(source, /ELECTRON_RUN_AS_NODE: "1"/);
  assert.doesNotMatch(source, /utilityProcess/);
  const server = await readFile(new URL("../server/index.mjs", import.meta.url), "utf8");
  assert.match(server, /const candidateBootstrapToken = process\.env\.BATON_BOOTSTRAP_TOKEN;\s*delete process\.env\.BATON_BOOTSTRAP_TOKEN;/);
  assert.match(source, /X-Baton-Bootstrap/);
  assert.doesNotMatch(source, /setup\?token=/);
  const packagedCheck = await readFile(new URL("../scripts/test-packaged-electron.mjs", import.meta.url), "utf8");
  assert.match(packagedCheck, /\["--verify", "--deep", "--strict", appBundle\]/);
  assert.match(packagedCheck, /assert\.rejects\(execute\("\/usr\/bin\/codesign"/);
  assert.ok(packagedCheck.indexOf('"--strict", appBundle') < packagedCheck.indexOf("await electron.launch"));
});

test("packaging stops before builder when the locked Electron installer is unavailable", async () => {
  await mkdir(new URL("../.data/", import.meta.url), { recursive: true });
  const fixture = await mkdtemp(new URL("../.data/electron-installer-failure-", import.meta.url));
  try {
    await writeFile(join(fixture, "package.json"), await readFile(new URL("../package.json", import.meta.url)));
    await assert.rejects(promisify(execFile)("npm", ["run", "package:mac"], { cwd: fixture }),
      (error) => error.code === 1 && /Cannot find module/.test(error.stderr) && !/>\s*electron-builder/.test(error.stdout));
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("release lockfile includes optional signing dependencies on every build platform", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);
  for (const name of ["@electron/windows-sign", "@electron/windows-sign/node_modules/fs-extra", "cross-dirname", "postject", "postject/node_modules/commander"]) {
    assert.ok(lock.packages[`node_modules/${name}`]?.integrity, `missing locked signing dependency: ${name}`);
  }
});

test("macOS GitHub Release workflow is manual, verified, and explicit about Beta trust", async () => {
  const workflow = await readFile(new URL("../.github/workflows/release-macos-beta.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n  push:/);
  assert.match(workflow, /confirmation:/);
  assert.match(workflow, /UNSIGNED_BETA/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /permissions:\n      contents: write/);
  assert.match(workflow, /runs-on: macos-14/);
  assert.match(workflow, /git show-ref --tags --verify --quiet/);
  assert.match(workflow, /Release tag must match package\.json version/);
  assert.match(workflow, /GH_REPO: \$\{\{ github\.repository \}\}/);
  assert.match(workflow, /NOT Developer ID signed or Apple notarized/);
  assert.match(workflow, /--verify-tag/);
  assert.match(workflow, /npm ci/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /npm run check:impact/);
  assert.match(workflow, /npm run package:mac/);
  assert.match(workflow, /npm run package:mac:check/);
  assert.match(workflow, /shasum -a 256/);
  assert.match(workflow, /actions\/upload-artifact@v4/);
  assert.match(workflow, /needs: build/);
  assert.match(workflow, /actions\/download-artifact@v4/);
  assert.match(workflow, /sha256sum --check/);
  assert.match(workflow, /gh release create/);
  assert.match(workflow, /release-artifact-id: \$\{\{ steps\.release-artifact\.outputs\.artifact-id \}\}/);
  assert.match(workflow, /actions: write/);
  assert.match(workflow, /ARTIFACT_ID: \$\{\{ needs\.build\.outputs\.release-artifact-id \}\}/);
  const cleanup = workflow.slice(workflow.indexOf('      - name: Remove transferred artifact'));
  assert.ok(workflow.indexOf('gh release create') < workflow.indexOf('      - name: Remove transferred artifact'));
  assert.doesNotMatch(cleanup, /always\(\)|continue-on-error|--paginate|releases\/assets/);
  assert.match(cleanup, /\^\[0-9\]\+\$/);
  assert.match(cleanup, /gh api --method DELETE "repos\/\$GH_REPO\/actions\/artifacts\/\$ARTIFACT_ID"/);
  assert.match(workflow, /retention-days: 1/);
});

test('draft-only asset uploads reject public or unknown Release states', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release-macos-beta.yml', import.meta.url), 'utf8');
  const step = workflow.split('      - name: Upload verified assets to an existing draft\n')[1].split('      - name: Remove transferred artifact')[0];
  const script = step.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const command = 'gh() { if [ "$1 $2" = "release view" ]; then printf "%s" "$DRAFT_TEST_VALUE"; else printf "UPLOAD\\n"; fi; };\n' + script;
  const run = promisify(execFile), env = {...process.env, RELEASE_TAG:'v0.1.3'};
  assert.equal((await run('bash',['-e','-c',command],{env:{...env,DRAFT_TEST_VALUE:'true'}})).stdout,'UPLOAD\n');
  for(const value of ['false','','unknown'])await assert.rejects(run('bash',['-e','-c',command],{env:{...env,DRAFT_TEST_VALUE:value}}),error=>{
    assert.equal(error.code,1);assert.equal(error.stdout,'');assert.match(error.stderr,/only on an existing draft/);return true;
  });
});

test("release artifact cleanup accepts only its exact numeric build output", async () => {
  const workflow = await readFile(new URL("../.github/workflows/release-macos-beta.yml", import.meta.url), "utf8");
  const script = workflow.slice(workflow.indexOf('      - name: Remove transferred artifact')).split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const run = promisify(execFile);
  const command = 'gh() { printf "<%s>\\n" "$@"; };\n' + script;
  const env = { ...process.env, GH_REPO: 'fixture/baton', ARTIFACT_ID: '123456' };
  const result = await run('bash', ['-e', '-c', command], { env });
  assert.equal(result.stdout, '<api>\n<--method>\n<DELETE>\n<repos/fixture/baton/actions/artifacts/123456>\n');
  for (const id of ['', 'all', '../releases', '123/456', '123; echo unexpected']) {
    await assert.rejects(run('bash', ['-e', '-c', command], { env: { ...env, ARTIFACT_ID: id } }), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '', 'invalid IDs must never invoke gh');
      assert.match(error.stderr, /Missing exact build artifact ID/);
      return true;
    });
  }
});

test("GitHub quality workflow installs the supported runtime before desktop checks", async () => {
  const workflow = await readFile(new URL("../.github/workflows/quality.yml", import.meta.url), "utf8");
  assert.match(workflow, /node-version: 24/);
  assert.match(workflow, /cache: npm/);
  assert.match(workflow, /- run: npm ci/);
  assert.match(workflow, /- run: npm run desktop:check/);
});

test("workspace copy writes the exact path and rejects unrelated frames", async () => {
  const source = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  const code = source.slice(source.indexOf('  ipcMain.handle("desktop:workspace:copy-path"'), source.indexOf("  ipcMain.handle('desktop:cli:status'"));
  let handler, copied;
  const controlOrigin = "http://127.0.0.1:51983";
  const mainFrame = { url: `${controlOrigin}/runs/run_one` }, contents = { mainFrame };
  vm.runInNewContext(code, { $t, ipcMain: { handle: (_name, fn) => { handler = fn; } }, contents, controlOrigin, isConsoleURL, isWorkspaceSettingsPath, URL, clipboard: { writeText: text => { copied = text; } } });
  const event = { sender: contents, senderFrame: mainFrame };
  const path = "/Users/test/workspaces/任务/run_one";
  assert.equal(handler(event, path), true);
  assert.equal(copied, path);
  assert.throws(() => handler({ ...event, senderFrame: { ...mainFrame } }, path));
  assert.throws(() => handler({ ...event, sender: {} }, path));
  for (const route of ["/settings/workspaces", "/settings/workspace", "/settings/devices", "/settings/logs"]) {
    mainFrame.url = controlOrigin + route;
    assert.equal(handler(event, path), true);
  }
  for (const url of [`${controlOrigin}/settings/general`, "https://example.com/runs/one"]) {
    mainFrame.url = url;
    assert.throws(() => handler(event, path));
  }
  assert.equal(copied, path);
});

test("workspace opening resolves the authenticated current Run or displayed storage directory", async () => {
  const source = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  const code = source.slice(source.indexOf('  ipcMain.handle("desktop:workspace:open-directory"'), source.indexOf('  ipcMain.handle("desktop:workspace:copy-path"'));
  const controlOrigin = "http://127.0.0.1:51983", mainFrame = { url: `${controlOrigin}/runs/run_one` };
  const path = "/fixture/workspaces/任务/run_one";
  let handler, opened, ok = true, directory = true, failure = "", fetchError = null, workspace = { run: { id: "run_one", task: { workspacePath: path } } };
  const contents = { mainFrame, session: { fetch: async (url, options) => {
    if (fetchError) throw fetchError;
    assert.equal(url, mainFrame.url.includes("/settings/") ? `${controlOrigin}/api/settings/workspace` : `${controlOrigin}/api/runs/run_one/workspace?view=compact`);
    assert.equal(options.credentials, "include"); assert.equal(options.redirect, "error");
    return { ok, json: async () => workspace };
  } } };
  vm.runInNewContext(code, { $t, ipcMain: { handle: (_name, fn) => { handler = fn; } }, contents, controlOrigin, isConsoleURL, isWorkspaceSettingsPath, URL, AbortSignal,
    isAbsolute: value => value.startsWith("/"), lstat: async () => ({ isDirectory: () => directory }), shell: { openPath: async value => { opened = value; return failure; } } });
  const event = { sender: contents, senderFrame: mainFrame };
  assert.equal(await handler(event), true); assert.equal(opened, path); opened = null;
  await assert.rejects(handler(event, "/arbitrary/path"));
  await assert.rejects(handler({ ...event, sender: {} }));
  await assert.rejects(handler({ ...event, senderFrame: { ...mainFrame } }));
  for (const url of [`${controlOrigin}/settings/general`, `${controlOrigin}/runs/run_one/extra`, "https://example.com/runs/run_one"]) {
    mainFrame.url = url; await assert.rejects(handler(event));
  }
  mainFrame.url = `${controlOrigin}/runs/run_one`;
  // Business routes wait for Store initialization; its workspace phase can hold on an external
  // volume's macOS file-access grant. A raw TimeoutError must not reach the user.
  fetchError = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  await assert.rejects(handler(event), /尚未就绪/);
  fetchError = Object.assign(new Error("aborted"), { name: "AbortError" });
  await assert.rejects(handler(event), /尚未就绪/);
  fetchError = new Error("ECONNREFUSED");
  await assert.rejects(handler(event), /无法连接本机服务/);
  fetchError = null;
  assert.equal(opened, null, "no directory is opened when the lookup fails");
  ok = false; await assert.rejects(handler(event), /已登录/); ok = true;
  directory = false; await assert.rejects(handler(event), /不可用/); directory = true;
  workspace = { run: { id: "run_other", task: { workspacePath: path } } }; await assert.rejects(handler(event), /不可用/);
  assert.equal(opened, null);
  workspace = { businessRoot: "/fixture/business", workspaceRoot: "/fixture/draft" };
  for (const route of ["/settings/workspaces", "/settings/workspace", "/settings/devices"]) {
    mainFrame.url = controlOrigin + route;
    assert.equal(await handler(event), true); assert.equal(opened, workspace.businessRoot);
    await assert.rejects(handler(event, "/arbitrary/path"));
  }
  mainFrame.url = controlOrigin + "/settings/logs"; await assert.rejects(handler(event));
  mainFrame.url = controlOrigin + "/runs/run_one";
  workspace = { run: { id: "run_one", task: { workspacePath: path } } }; failure = "系统拒绝";
  await assert.rejects(handler(event), /系统拒绝/);
});

test("all Chromium persistent and diagnostic paths stay in the instance data root",async()=>{
  const paths=desktopBrowserPaths('/fixture/.baton');
  assert.deepEqual(paths,{userData:'/fixture/.baton/browser',sessionData:'/fixture/.baton/browser',logs:'/fixture/.baton/electron-logs',crashDumps:'/fixture/.baton/crash-dumps'});
  assert.throws(()=>desktopBrowserPaths('relative'),/绝对路径/);
  const source=await readFile(new URL('../apps/electron/main.mjs',import.meta.url),'utf8');
  assert.ok(source.indexOf('app.setPath(name,path)')<source.indexOf('app.whenReady'));
});

/** Include the shared workbench overrides and native density in presentation assertions. */
async function readPresentation() {
  const [tokens, shared, density] = await Promise.all([
    readFile(new URL("../web/tokens.css", import.meta.url), "utf8"),
    readRendererStyles(),
    readFile(new URL("../apps/electron/compact.css", import.meta.url), "utf8")
  ]);
  return tokens + shared.slice(shared.indexOf("/* The html anchor")) + density;
}

test("locale handoff gives the catalog only to the console main frame and keeps failures silent", async () => {
  const source = await readFile(new URL("../apps/electron/main.mjs", import.meta.url), "utf8");
  const code = source.slice(source.indexOf('  ipcMain.on("desktop:locale:get"'), source.indexOf('  ipcMain.handle("desktop:language:set"'));
  const controlOrigin = "http://127.0.0.1:51983", mainFrame = { url: `${controlOrigin}/tasks` }, contents = { mainFrame };
  const messages = { "确认": "Confirm" };
  let handler;
  vm.runInNewContext(code, { ipcMain: { on: (name, fn) => { assert.equal(name, "desktop:locale:get"); handler = fn; } }, contents, controlOrigin, isConsoleURL, language: "system", localeMessages: messages, currentLocale: () => "en" });
  const read = event => { handler(event); return event.returnValue; };
  const allowed = read({ sender: contents, senderFrame: mainFrame });
  console.log("console main frame receives", JSON.stringify({ ...allowed, messages: Object.keys(allowed.messages).length }));
  assert.deepEqual({ ...allowed }, { language: "system", locale: "en", messages });
  assert.equal(allowed.messages, messages, "the parsed host catalog is handed over as is");
  assert.equal(read({ sender: contents, senderFrame: { url: `${controlOrigin}/tasks` } }), null, "subframes get nothing");
  assert.equal(read({ sender: {}, senderFrame: mainFrame }), null, "other web contents get nothing");
  assert.equal(read({ sender: contents, senderFrame: { ...mainFrame, url: "https://example.com/" } }), null, "foreign origins get nothing");
  const preload = await readFile(new URL("../apps/electron/preload.cjs", import.meta.url), "utf8");
  let exposed;
  vm.runInNewContext(preload, { process: { isMainFrame: true }, location: { origin: controlOrigin }, document: { addEventListener() {} }, window: { addEventListener() {} },
    require: () => ({ ipcRenderer: { on() {}, invoke() {}, sendSync: () => { throw new Error("host closed"); } }, contextBridge: { exposeInMainWorld: (_name, value) => { exposed = value; } } }) });
  assert.equal(exposed.locale, null, "a failed synchronous read keeps the source language");
});

test('Bate uses a distinct signed identity, private instance, CLI and LAN listener', async () => {
  const { desktopEdition } = await import('../client/desktop-edition.mjs');
  const stable = desktopEdition(), bate = desktopEdition('bate');
  for (const key of ['name', 'bundleId', 'configDir', 'cli', 'port']) assert.notEqual(stable[key], bate[key]);
  assert.equal(bate.bundleId, 'com.baton.desktop.bate');
  assert.equal(bate.port, 9584);
  assert.equal(stable.port, 9582);
});
