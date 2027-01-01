// Local account, device, notification, Relay and phone management.
import { edition } from "../../../client/desktop-edition.mjs";
import { notifications } from "../../../client/contracts/notifications.mjs";
import { networkInterfaces } from "node:os";
import { workspaceIdentity } from "../../workspace-identity.mjs";
import { provisionWorkspace, workspaceDisplayName, workspaceOrigin } from "../../workspace-config.mjs";
import { randomUUID, X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { readJson, sendJson } from "../json.mjs";

/** Get notification preferences. */
function getNotificationPreferences({ app, response }) {
  const { notifications } = app;
  sendJson(response, 200, notifications().preferences());
  return true;
}

/** Validate the device session before and after reading even an unsupported request. */
async function withPushDevice(call, handler) {
  const { request, response, context } = call;
  const { device } = context;
  if (!context.remote || device?.scope !== "mobile" || !context.sessionValid?.()) {
    sendJson(response, 403, { error: handler === receiveCrash ? "仅限当前手机设备" : "仅当前手机设备可注册推送" });
    return true;
  }
  const input = await readJson(request, 8192);
  if (!context.sessionValid()) {
    sendJson(response, 401, { error: "请重新登录" });
    return true;
  }
  if (!handler) throw Error("仅可操作当前设备的推送注册");
  return handler({ ...call, device, input });
}

// Serialize atomic replacements so concurrent submissions cannot lose another report.
let saves = Promise.resolve();
async function receiveCrash({app, response, input}) {
  const {installationId,id,platform,version,reason,actions} = input ?? {};
  if (!installationId || installationId !== app.store.getInstallationId() ||
      typeof id !== "string" || !/^\d{13}-[a-z0-9]{1,16}$/.test(id) ||
      !["ios","android"].includes(platform) || typeof version !== "string" || !/^[\d.]{1,24}$/.test(version) ||
      typeof reason !== "string" || reason.length > 1500 ||
      (reason.startsWith("ios:") && !/^ios:NS(?:InvalidArgument|Range|InternalInconsistency|Generic)?Exception(?: |$)/.test(reason)) ||
      !/^(js|android|ios):[\w.$-]{1,100}( [\w.$:+-]{1,120}){0,12}$/.test(reason) ||
      !Array.isArray(actions) || actions.length > 96 || !actions.every(line =>
        typeof line === "string" && /^\d{13} (touch|open) (task|chat|settings|projects|agents|teams|other)$/.test(line)) ||
      Object.keys(input).length !== 6) {
    return sendJson(response,400,{error:"无效的崩溃报告"});
  }
  const file = join(app.storage.controlRoot,"mobile-crashes.json");
  const save = saves.then(async () => {
    const reports = JSON.parse(await readFile(file,"utf8").catch(error => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    }));
    if (reports.some(report => report.id === id)) return;
    // Older clients may include numbers parsed from caller-controlled messages.
    const category = reason.split(" ",1)[0];
    const safeReason = reason.startsWith("js:")
      ? (/^js:(?:Type|Range|Reference|Syntax)?Error$/.test(category) ? category : "js:Error")
      : reason;
    reports.push({id,platform,version,reason:safeReason,actions,receivedAt:Date.now()});
    await writeFile(file+".tmp",JSON.stringify(reports.slice(-100)),{mode:0o600});
    await rename(file+".tmp",file);
  });
  saves = save.catch(() => {});
  await save;
  sendJson(response,200,{id});
}

/** Register the authenticated mobile device. */
function registerPushDevice({ app, response, device, input }) {
  const { notifications } = app;
  sendJson(response, 200, notifications().register(device.source, device.id, input));
}

/** Unregister push device. */
function unregisterPushDevice({ app, response, device, input }) {
  const { notifications } = app;
  if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).length) throw Error("仅可操作当前设备的推送注册");
  notifications().unregister(device.source, device.id);
  sendJson(response, 200, { registered: false });
}

/** Authorize all local notification settings paths before reporting a missing method. */
function withLocalNotifications(call, handler) {
  const { app, context, response, request } = call;
  const { notifications } = app;
  if (context.remote || !app.auth.session(request)) {
    sendJson(response, 403, { error: "请在本机管理通知" });
    return true;
  }
  const service = notifications();
  return handler ? handler({ ...call, service }) : false;
}

/** Save notification preferences. */
function saveNotificationPreferences({ body, response, service }) {
  sendJson(response, 200, service.update(body));
}

/** Get current workspace. */
function getCurrentWorkspace({ app, request, response }) {
  const { storage, localAccountDevice, accountRelay } = app;
  const identity = app.workspaceConfig?.mode === "local" ? workspaceIdentity(storage.controlRoot, "local", app.auth) : null;
  try {
    const local = localAccountDevice();
    sendJson(response, 200, {
      local: true,
      connectionError: app.workspaceError || null,
      deviceId: "local",
      name: workspaceDisplayName(app.workspaceConfig),
      username: app.auth.session(request)?.username,
      origin: app.workspaceConfig?.origin || null,
      fingerprint: app.workspaceConfig?.cert && new X509Certificate(readFileSync(app.workspaceConfig.cert)).fingerprint256,
      devices: [
        local,
        ...(identity?.accountDevices("human_operator") || []),
        ...(app.workspaceConfig?.mode === "cloud"
          ? []
          : accountRelay().settings().devices)
      ]
    });
  } finally {
    identity?.close();
  }
  return true;
}

/** Remove account device. */
function removeAccountDevice({ app, request, response, params, context }) {
  const { storage, notifications, accountRelay } = app;
  if (context.remote || !app.auth.session(request) || app.workspaceConfig?.mode === "cloud") {
    sendJson(response, 403, { error: "请在本机管理登录设备" });
    return true;
  }
  const id = params.deviceId;
  const relay = accountRelay();
  if (relay.settings().devices.some((device) => device.id === id)) relay.revoke(id);
  else {
    const identity = workspaceIdentity(storage.controlRoot, "local", app.auth);
    try {
      if (!identity.accountDevices("human_operator").some((device) => device.id === id)) {
        sendJson(response, 404, { error: "设备不存在" });
        return true;
      }
      identity.revoke(id);
      notifications().unregister("direct", id);
    } finally {
      identity.close();
    }
  }
  sendJson(response, 200, { ok: true });
  return true;
}

/** Authorize Relay management and preserve its namespace-specific missing response. */
function withLocalRelay(call, handler) {
  const { app, context, response, request } = call;
  const { accountRelay } = app;
  if (context.remote || !app.auth.session(request) || app.workspaceConfig?.mode === "cloud") {
    sendJson(response, 403, { error: "请在 Mac 登录后管理 Relay" });
    return true;
  }
  const relay = accountRelay();
  response.setHeader("Cache-Control", "no-store");
  if (handler) return handler({ ...call, relay });
  sendJson(response, 404, { error: "未找到" });
}

/** Get relay settings. */
function getRelaySettings({ response, relay }) {
  sendJson(response, 200, relay.settings());
}

async function updateRelaySettings({ request, response, relay }) {
  const body = await readJson(request);
  sendJson(response, 200, relay.setEnabled(body?.enabled));
}

/** Invite relay device. */
async function inviteRelayDevice({ response, relay }) {
  const { default: QRCode } = await import("qrcode");
  const invite = await relay.invite();
  sendJson(response, 201, { ...invite, qr: await QRCode.toDataURL(invite.link) });
}

/** Revoke relay device. */
function revokeRelayDevice({ response, params, relay }) {
  relay.revoke(params.deviceId);
  sendJson(response, 200, relay.settings());
}

/** Keep cloud and unconfigured-phone responses for unknown paths and methods. */
function withLocalPhone(call, handler) {
  const { app, response } = call;
  if (app.workspaceConfig?.mode === "cloud") {
    sendJson(response, 403, { error: "云端使用账号登录" });
    return true;
  }
  if (handler) return handler(call);
  if (!app.workspaceConfig) throw Error("请先启用手机连接");
  return false;
}

/** Get phone status. */
function getPhoneStatus({ app, response }) {
  const address = Object.values(networkInterfaces())
    .flat()
    .find((a) => a?.family === "IPv4" && !a.internal)?.address;
  sendJson(response, 200, {
    origin: app.workspaceConfig?.origin || null,
    pairingOrigin: app.workspaceConfig?.accessOrigin || app.workspaceConfig?.pairingOrigin || app.workspaceConfig?.origin || null,
    error: app.workspaceError || null,
    suggested: address ? "http://" + address + ":" + edition.port : ""
  });
  return true;
}

/** Enable phone. */
async function enablePhone({ app, request, response }) {
  const { storage, lockWorkspace, listenWorkspace } = app;
  const { origin, relay } = await readJson(request);
  if (app.workspaceConfig) throw Error("手机连接已配置");
  if (!relay && Number(new URL(origin).port || 443) !== edition.port) throw Error("局域网直连端口为 " + edition.port);
  lockWorkspace();
  const config = provisionWorkspace(storage.controlRoot, { mode: "local", origin, port: edition.port, bind: relay ? "127.0.0.1" : "0.0.0.0" });
  app.workspaceConfig = config;
  try {
    await listenWorkspace();
  } catch (error) {
    app.workspaceConfig = null;
    await import("node:fs/promises").then((fs) => fs.unlink(join(storage.controlRoot, "workspace-service.json")));
    throw error;
  }
  sendJson(response, 200, { ok: true });
  return true;
}

/** Save phone address. */
async function savePhoneAddress({ app, request, response }) {
  const { storage } = app;
  if (!app.workspaceConfig) throw Error("请先启用手机连接");
  const { origin } = await readJson(request);
  const next = workspaceOrigin(origin);
  const file = join(storage.controlRoot, "workspace-service.json");
  const temp = file + "." + randomUUID();
  writeFileSync(temp, JSON.stringify({ ...app.workspaceConfig, accessOrigin: next }, null, 2), { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
  app.workspaceConfig.accessOrigin = next;
  sendJson(response, 200, { origin: next });
  return true;
}

export const notificationPreferences = {
  routes: [{ method: "GET", path: "/api/settings/notifications", contract: notifications.get, handler: getNotificationPreferences }]
};

export const pushDevices = {
  accepts: (path) => path === "/api/devices/current/push" || path === "/api/devices/current/crashes",
  dispatch: withPushDevice,
  routes: [
    { method: "POST", path: "/api/devices/current/crashes", handler: receiveCrash },
    { method: "PUT", path: "/api/devices/current/push", handler: registerPushDevice },
    { method: "DELETE", path: "/api/devices/current/push", handler: unregisterPushDevice }
  ]
};

export const notificationSettings = {
  accepts: (path) => path === "/api/settings/notifications" || path.startsWith("/api/settings/notifications/"),
  dispatch: withLocalNotifications,
  routes: [
    { method: "PUT", path: "/api/settings/notifications", contract: notifications.update, bodyLimit: 8192, handler: saveNotificationPreferences }
  ]
};

export const accountDevices = {
  routes: [
    { method: "GET", path: "/api/settings/current-workspace", handler: getCurrentWorkspace },
    { method: "DELETE", path: "/api/account/devices/:deviceId([a-f0-9-]{32,36})", handler: removeAccountDevice }
  ]
};

export const relayAccountRoutes = {
  accepts: (path) => path === "/api/account/relay" || path.startsWith("/api/account/relay/"),
  dispatch: withLocalRelay,
  routes: [
    { method: "GET", path: "/api/account/relay", handler: getRelaySettings },
    { method: "PATCH", path: "/api/account/relay", handler: updateRelaySettings },
    { method: "POST", path: "/api/account/relay/invites", handler: inviteRelayDevice },
    { method: "DELETE", path: "/api/account/relay/devices/:deviceId([a-f0-9]{32})", handler: revokeRelayDevice }
  ]
};

export const phoneRoutes = {
  accepts: (path) => path.startsWith("/api/phone/"),
  dispatch: withLocalPhone,
  routes: [
    { method: "GET", path: "/api/phone/status", handler: getPhoneStatus },
    { method: "POST", path: "/api/phone/enable", handler: enablePhone },
    { method: "PUT", path: "/api/phone/address", handler: savePhoneAddress }
  ]
};
