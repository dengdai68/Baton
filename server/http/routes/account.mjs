// Local account, device, notification, Relay and phone management.
import { networkInterfaces, hostname } from "node:os";
import { workspaceIdentity } from "../../workspace-identity.mjs";
import { provisionWorkspace, workspaceOrigin } from "../../workspace-config.mjs";
import { randomUUID, X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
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
    sendJson(response, 403, { error: "仅当前手机设备可注册推送" });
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
async function saveNotificationPreferences({ request, response, service }) {
  sendJson(response, 200, service.update(await readJson(request, 8192)));
}

/** Get push credential. */
function getPushCredential({ response, params, service }) {
  sendJson(response, 200, service.credentials.metadata(params.kind));
}

/** Save push credential. */
async function savePushCredential({ request, response, params, service }) {
  sendJson(response, 200, service.credentials.save(params.kind, await readJson(request, 32768)));
}

/** Remove push credential. */
function removePushCredential({ response, params, service }) {
  sendJson(response, 200, service.credentials.remove(params.kind));
}

/** Test notifications. */
async function testNotifications({ request, response, service }) {
  const { deviceId } = await readJson(request, 1024);
  if (deviceId !== undefined && (typeof deviceId !== "string" || !/^[a-f0-9-]{32,36}$/.test(deviceId))) throw Error("设备 ID 无效");
  sendJson(response, 202, service.test(deviceId));
}

/** Get current workspace. */
function getCurrentWorkspace({ app, request, response }) {
  const { storage, notifications, localAccountDevice, accountRelay } = app;
  const identity = app.workspaceConfig?.mode === "local" ? workspaceIdentity(storage.controlRoot, "local", app.auth) : null;
  try {
    const local = localAccountDevice();
    sendJson(response, 200, {
      local: true,
      connectionError: app.workspaceError || null,
      deviceId: "local",
      name: app.workspaceConfig?.name || hostname(),
      username: app.auth.session(request)?.username,
      origin: app.workspaceConfig?.origin || null,
      fingerprint: app.workspaceConfig?.cert && new X509Certificate(readFileSync(app.workspaceConfig.cert)).fingerprint256,
      devices: [
        local,
        ...(identity?.accountDevices("human_operator") || []).map((d) => ({ ...d, push: notifications().publicDevice("direct", d.id) })),
        ...(app.workspaceConfig?.mode === "cloud"
          ? []
          : accountRelay()
              .settings()
              .devices.map((d) => ({ ...d, push: notifications().publicDevice("relay", d.id) })))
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
    suggested: address ? "http://" + address + ":9582" : ""
  });
  return true;
}

/** Enable phone. */
async function enablePhone({ app, request, response }) {
  const { storage, lockWorkspace, listenWorkspace } = app;
  const { origin, relay } = await readJson(request);
  if (app.workspaceConfig) throw Error("手机连接已配置");
  if (!relay && Number(new URL(origin).port || 443) !== 9582) throw Error("局域网直连端口为 9582");
  lockWorkspace();
  const config = provisionWorkspace(storage.controlRoot, { mode: "local", origin, port: 9582, bind: relay ? "127.0.0.1" : "0.0.0.0" });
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
  routes: [{ method: "GET", path: "/api/settings/notifications", handler: getNotificationPreferences }]
};

export const pushDevices = {
  accepts: (path) => path === "/api/devices/current/push",
  dispatch: withPushDevice,
  routes: [
    { method: "PUT", path: "/api/devices/current/push", handler: registerPushDevice },
    { method: "DELETE", path: "/api/devices/current/push", handler: unregisterPushDevice }
  ]
};

export const notificationSettings = {
  accepts: (path) => path === "/api/settings/notifications" || path.startsWith("/api/settings/notifications/"),
  dispatch: withLocalNotifications,
  routes: [
    { method: "PUT", path: "/api/settings/notifications", handler: saveNotificationPreferences },
    { method: "GET", path: "/api/settings/notifications/credentials/:kind(apns|fcm)", handler: getPushCredential },
    { method: "PUT", path: "/api/settings/notifications/credentials/:kind(apns|fcm)", handler: savePushCredential },
    { method: "DELETE", path: "/api/settings/notifications/credentials/:kind(apns|fcm)", handler: removePushCredential },
    { method: "POST", path: "/api/settings/notifications/test", handler: testNotifications }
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
