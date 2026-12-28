const { contextBridge, ipcRenderer } = require("electron");

// Read once per page load, before page scripts run: the interface translator needs the
// language synchronously. A failure keeps the source language.
function readSnapshot(channel) {
  try { return ipcRenderer.sendSync(channel); } catch { return null; }
}

// Closed host operations. Main validates frame/route; install requires native consent.
if (process.isMainFrame && /^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin)) {
  // Native tray clicks do not enter Chromium's pointer modality. Suppress only
  // the restored navigation ring, without moving focus or touching text fields.
  let restoredNavigation = null;
  const clearRestoredFocus = () => {
    restoredNavigation?.removeAttribute("data-desktop-restored-focus");
    restoredNavigation = null;
  };
  ipcRenderer.on("desktop:tray-restore", () => {
    clearRestoredFocus();
    const active = document.activeElement;
    if (active?.matches(".nav-item")) {
      restoredNavigation = active;
      active.setAttribute("data-desktop-restored-focus", "");
    }
  });
  window.addEventListener("keydown", event => {
    if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) clearRestoredFocus();
  }, true);
  window.addEventListener("pointerdown", clearRestoredFocus, true);
  document.addEventListener("focusout", event => {
    if (event.target === restoredNavigation) clearRestoredFocus();
  }, true);
  contextBridge.exposeInMainWorld("batonDesktop", Object.freeze({
    openExternalWorkspace: (address,name,password) => ipcRenderer.invoke("desktop:workspace:login", address,name,password),
    workspaceChoices: (address, action) => ipcRenderer.invoke("desktop:workspace:choices",address,action),
    workspaceHealth: address => ipcRenderer.invoke("desktop:workspace:health",address),
    copyWorkspacePath: (text) => ipcRenderer.invoke("desktop:workspace:copy-path", text),
    openWorkspaceDirectory: () => ipcRenderer.invoke("desktop:workspace:open-directory"),
    getPreferences: () => ipcRenderer.invoke("desktop:preferences:get"),
    setCloseMode: (mode) => ipcRenderer.invoke("desktop:preferences:set", mode),
    getServiceStatus: () => ipcRenderer.invoke("desktop:service:status"),
    setResidentService: (resident) => ipcRenderer.invoke("desktop:service:resident", resident),
    setAppearance: (theme) => ipcRenderer.invoke("desktop:appearance:set", theme),
    locale: readSnapshot("desktop:locale:get"),
    searchShortcuts: readSnapshot("desktop:search-shortcuts:get"),
    setSearchShortcuts: value => ipcRenderer.invoke("desktop:search-shortcuts:set", value),
    setLanguage: (language) => ipcRenderer.invoke("desktop:language:set", language),
    getCliInstallation: () => ipcRenderer.invoke("desktop:cli:status"),
    installCli: () => ipcRenderer.invoke("desktop:cli:install"),
    getAppUpdateState: () => ipcRenderer.invoke("desktop:updates:status"),
    checkAppUpdate: () => ipcRenderer.invoke("desktop:updates:check"),
    downloadAppUpdate: () => ipcRenderer.invoke("desktop:updates:download"),
    installAppUpdate: () => ipcRenderer.invoke("desktop:updates:install"),
    respondToAppUpdate: (action, version) => ipcRenderer.invoke("desktop:updates:respond", action, version),
    setAutomaticUpdates: (enabled) => ipcRenderer.invoke("desktop:updates:automatic", enabled),
    setAppUpdateChannel: (channel) => ipcRenderer.invoke("desktop:updates:channel", channel),
    onNoticeFallback: listener => {
      const handler = (_event,notice) => listener(notice);
      ipcRenderer.on('desktop:notice:fallback',handler);
      return () => ipcRenderer.removeListener('desktop:notice:fallback',handler);
    },
    openNotificationSettings: () => ipcRenderer.invoke("desktop:notice:settings"),
    openNotice: id => ipcRenderer.invoke('desktop:notice:open',id),
    onAppUpdate: (listener) => {
      if (typeof listener !== 'function') return () => {};
      const handler = (_event, value) => listener(value);
      ipcRenderer.on('desktop:updates:changed', handler);
      return () => ipcRenderer.removeListener('desktop:updates:changed', handler);
    }
  }));
}
