import { $t, currentLocale } from "../../client/i18n.mjs";
import { fileURLToPath } from "node:url";
import { showSizedToContent } from "./app-dialog.mjs";

const WIDTH = 520;

// This window belongs to main, not to the authenticated Console renderer. The
// only result is one fixed choice from its exact trusted local main frame.
export function confirmCliInstallation({ BrowserWindow, parent, status, signal, backgroundColor = "#ffffff" }) {
  if (signal?.aborted || parent.isDestroyed()) return Promise.resolve(false);
  const page = new URL("./cli-confirmation.html", import.meta.url);
  page.searchParams.set("commandPath", status.commandPath);
  for (const path of status.profilePaths) page.searchParams.append("profilePath", path);
  // The local page has no translator of its own; main passes the translated wording.
  page.searchParams.set("lang", currentLocale());
  page.searchParams.set("messages", JSON.stringify({
    title: $t("安装 Baton CLI"), allow: $t("允许在当前用户的 Shell 中使用 {0}？"), launcher: $t("受管启动器"),
    path: $t("PATH 配置"), pathDescription: $t("仅添加 Baton 标记块，保留原有配置。"),
    note: $t("不使用 sudo，不覆盖其他同名命令，不改变 CLI 登录。安装后请新开终端；移动客户端后需重新安装。"),
    cancel: $t("取消"), install: $t("安装 CLI"),
  }));
  const allowedFiles = new Set([
    new URL("./cli-confirmation.html", import.meta.url).href,
    new URL("./cli-confirmation.js", import.meta.url).href,
    new URL("./cli-confirmation.css", import.meta.url).href,
    new URL("./compact.css", import.meta.url).href,
    // Colors, type and buttons come from the shared tokens; the icon matches the app dialog.
    new URL("../../web/tokens.css", import.meta.url).href,
    new URL("../../web/icons/application-ui.png", import.meta.url).href,
  ]);
  const dialog = new BrowserWindow({
    parent, modal: true, show: false, width: WIDTH, height: 360,
    resizable: false, minimizable: false,
    maximizable: false, fullscreenable: false, title: $t("安装 Baton CLI"),
    backgroundColor, autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, webviewTag: false, partition: "baton-cli-confirmation" },
  });
  const contents = dialog.webContents;
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.webRequest.onBeforeRequest((details, callback) => {
    let permitted = false;
    try {
      const resource = new URL(details.url); resource.search = ""; resource.hash = "";
      permitted = allowedFiles.has(resource.href);
    } catch { /* malformed and non-file requests are denied */ }
    callback({ cancel: !permitted });
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const event of ["will-navigate", "will-redirect", "will-attach-webview"]) contents.on(event, event => event.preventDefault());
  return new Promise(resolve => {
    let settled = false;
    function finish(accepted = false) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      parent.off("closed", cancel);
      if (!dialog.isDestroyed()) dialog.destroy();
      resolve(accepted);
    }
    const cancel = () => finish(false);
    signal?.addEventListener("abort", cancel, { once: true });
    parent.once("closed", cancel);
    dialog.once("closed", cancel);
    contents.once("render-process-gone", cancel);
    contents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => { if (isMainFrame) cancel(); });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (!isMainFrame || contents.mainFrame.url !== url) return;
      try {
        const selected = new URL(url), choice = selected.hash; selected.hash = "";
        if (selected.href !== page.href || !["#install", "#cancel"].includes(choice)) return;
        finish(choice === "#install");
      } catch { /* no result from an invalid URL */ }
    });
    // Sized to the measured content like the app dialog, so it never scrolls.
    dialog.once("ready-to-show", () => { if (!settled) showSizedToContent({ dialog, parent, isSettled: () => settled, width: WIDTH }); });
    if (signal?.aborted || parent.isDestroyed()) cancel();
    else void dialog.loadFile(fileURLToPath(new URL("./cli-confirmation.html", import.meta.url)), {
      search: page.search,
    }).catch(cancel);
  });
}
