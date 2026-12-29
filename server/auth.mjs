import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

import { auth as authContracts } from "../client/contracts/auth.mjs";
import { createRouter } from "./http/router.mjs";
import { sessionTokens, sessionLifetime } from "./session-tokens.mjs";

const derive = promisify(scrypt);
const digest = value => createHash("sha256").update(value).digest("hex");
const sessionCookieName = "baton_session";
const bootstrapCookieName = "baton_bootstrap";
const refreshCookieName = "baton_refresh";
const windowMs = 15 * 60 * 1000;
const hashPassword = (password, salt) => derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
function tokenFrom(request, name = sessionCookieName) {
  const values = (request.headers.cookie || "").split(";").map(x => x.trim()).filter(x => x.startsWith(name + "="));
  const token = values.length === 1 ? values[0].slice(name.length + 1) : "";
  return /^[a-f0-9]{64}$/.test(token) ? token : "";
}
function sameToken(actual, expected) {
  return typeof actual === "string" && typeof expected === "string" && actual.length === expected.length && actual.length === 64 && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}
function json(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}
async function credentials(request) {
  let body = "";
  for await (const chunk of request) { body += chunk; if (Buffer.byteLength(body) > 4096) throw new Error("invalid_body"); }
  return JSON.parse(body);
}
export function createAuth({ databasePath, origins = [], bootstrapToken = "", now = Date.now }) {
  if (!Array.isArray(origins) || origins.some(value => {
    const url = new URL(value);
    return value !== url.origin || !["https:", "http:"].includes(url.protocol) || (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  })) throw new Error("认证 origin 必须为精确 HTTPS 地址，HTTP 仅允许 loopback");
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  chmodSync(databasePath, 0o600);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS administrator (id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS login_limits (key TEXT PRIMARY KEY, started_at INTEGER NOT NULL, count INTEGER NOT NULL);`);
  const tokens = sessionTokens(db,now);
  const originSet = new Set(origins.map(value => new URL(value).origin));
  const hosts = new Set([...originSet].map(value => new URL(value).host));
  const bootstrapSecret = /^[a-f0-9]{64}$/.test(bootstrapToken) ? bootstrapToken : "";
  let bootstrapSessionToken = "", bootstrapSessionExpiresAt = 0;
  const cookie = (name, token, maxAge, origin) => `${name}=${token}; Path=/; HttpOnly; SameSite=Strict${maxAge === undefined ? "" : "; Max-Age=" + maxAge}${origin.startsWith("https:") ? "; Secure" : ""}`;
  const account = () => db.prepare("SELECT * FROM administrator WHERE id=1").get();
  const revoke = request => {
    const token = tokenFrom(request);
    if (cliGrants.delete(digest(token))) return;
    const grant = tokens.access(token);
    if (grant) tokens.revoke(grant.id);
  };
  const bootstrapEnabled = () => Boolean(bootstrapSecret || (bootstrapSessionToken && bootstrapSessionExpiresAt > now())) && !account();
  const bootstrapAuthorized = request => bootstrapEnabled() && bootstrapSessionExpiresAt > now() && sameToken(tokenFrom(request, bootstrapCookieName), bootstrapSessionToken);
  const bootstrapHeaderAuthorized = request => sameToken(typeof request.headers["x-baton-bootstrap"] === "string" ? request.headers["x-baton-bootstrap"] : "", bootstrapSecret);
  const issueBootstrapCookie = (origin, maxAge) => {
    bootstrapSessionToken = randomBytes(32).toString("hex");
    bootstrapSessionExpiresAt = maxAge === undefined ? Infinity : now() + maxAge * 1000;
    return cookie(bootstrapCookieName, bootstrapSessionToken, maxAge, origin);
  };
  const revokeBootstrapSession = () => { bootstrapSessionToken = ""; bootstrapSessionExpiresAt = 0; };
  const cliGrants = new Map();
  function session(request) {
    const token = tokenFrom(request);
    if (!token) return null;
    const hash = digest(token), grant = cliGrants.get(hash);
    const row = grant ? db.prepare('SELECT expires FROM token_sessions WHERE id=? AND access_hash=? AND expires>?').get(grant.parentId,grant.parentHash,now()) : tokens.access(token);
    if (grant && (!row || grant.expiresAt <= now())) { cliGrants.delete(hash); return null; }
    return row ? { username:account()?.username, expiresAt:grant?.expiresAt || row.expires } : null;
  }
  function consumeAttempt(ip) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM login_limits WHERE started_at<=?").run(now() - windowMs);
      const keys = [["all", 50], [digest(ip), 10]];
      for (const [key, limit] of keys) {
        if ((db.prepare("SELECT count FROM login_limits WHERE key=?").get(key)?.count || 0) >= limit) { db.exec("COMMIT"); return false; }
      }
      for (const [key] of keys) db.prepare("INSERT INTO login_limits VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET count=count+1").run(key, now());
      db.exec("COMMIT"); return true;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  async function verifyAdministrator(username, password) {
    const admin = account();
    if (!admin || typeof username !== 'string' || typeof password !== 'string' || password.length > 128) return null;
    const hash = await hashPassword(password, admin.salt);
    if (!timingSafeEqual(hash, Buffer.from(admin.password_hash, 'hex')) || username !== admin.username || account()?.salt !== admin.salt) return null;
    return {name:admin.username, version:digest(admin.salt)};
  }
  function validateAdministrator(username, password) {
    if (typeof username !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(username)) throw new Error("用户名需为 1–64 位字母、数字、点、下划线或连字符");
    if (typeof password !== "string" || password.length < 10 || password.length > 128) throw new Error("密码长度需为 10–128 字符");
  }
  async function createInitialAdministrator(username, password) {
    validateAdministrator(username, password);
    const salt = randomBytes(32).toString("hex"), hash = await hashPassword(password, salt);
    db.exec("BEGIN IMMEDIATE");
    try {
      if (account()) throw new Error("管理员已设置");
      db.prepare("INSERT INTO administrator VALUES (1, ?, ?, ?)").run(username, salt, hash.toString("hex"));
      db.exec("DELETE FROM token_sessions; DELETE FROM login_limits; COMMIT;");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function issueSession(request, response, origin, extraCookies = []) {
    revoke(request);
    const pair = tokens.issue(randomBytes(16).toString("hex"));
    const age = sessionLifetime/1000;
    response.setHeader("Set-Cookie", [cookie(sessionCookieName,pair.token,age,origin),cookie(refreshCookieName,pair.refreshToken,age,origin),...extraCookies]);
    return { username:account().username, expiresAt:pair.expiresAt };
  }
  /** Verify a well-formed login against the configured administrator. */
  async function login({ request, response, body }) {
    if (!await verifyAdministrator(body.username, body.password)) {
      json(response, 401, { error: "用户名或密码错误" });
      return;
    }
    json(response, 200, issueSession(request, response, request.headers.origin));
  }
  /** Revoke only after a valid logout request. */
  function logout({ request, response }) {
    revoke(request);
    response.setHeader("Set-Cookie", [sessionCookieName, refreshCookieName].map(name => cookie(name, "", 0, request.headers.origin)));
    json(response, 200, { ok: true });
  }
  const authWrites = createRouter([{ routes: [
    { method: "POST", path: "/api/auth/login", contract: authContracts.login, bodyLimit: 4096, handler: login },
    { method: "POST", path: "/api/auth/logout", contract: authContracts.logout, bodyLimit: 4096, handler: logout }
  ] }]);
  return {
    close: () => db.close(),
    session,
    verifyAdministrator,
    administratorIdentity() {
      const admin = account();
      return admin && {name:admin.username, version:digest(admin.salt)};
    },
    hasSession: () => Boolean(db.prepare('SELECT 1 FROM token_sessions WHERE expires>? LIMIT 1').get(now())),
    configured: () => Boolean(account()),
    async reauthenticate(request, password) {
      const current = session(request), admin = account();
      if (!current || !admin || !consumeAttempt(request.socket.remoteAddress || "unknown")) throw new Error("请重新登录或稍后重试");
      if (typeof password !== "string" || password.length > 128) throw new Error("当前密码不正确");
      const hash = await hashPassword(password, admin.salt);
      if (!timingSafeEqual(hash, Buffer.from(admin.password_hash, "hex")) || !session(request) || account()?.password_hash !== admin.password_hash) throw new Error("当前密码不正确");
    },
    establishResetSetup(response, origin) {
      if (account() || !originSet.has(origin)) throw new Error("无法创建首次设置会话");
      response.setHeader("Set-Cookie", [cookie(sessionCookieName, "", 0, origin), cookie(refreshCookieName, "", 0, origin), issueBootstrapCookie(origin, 600)]);
    },
    async setAdministrator(username, password) {
      validateAdministrator(username, password);
      const salt = randomBytes(32).toString("hex"), hash = await hashPassword(password, salt);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT OR REPLACE INTO administrator VALUES (1, ?, ?, ?)").run(username, salt, hash.toString("hex"));
        db.exec("DELETE FROM token_sessions; DELETE FROM login_limits; COMMIT;");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    async guard(request, response, url) {
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Frame-Options", "DENY");
      response.setHeader("Cache-Control", "no-store");
      if (!hosts.has(request.headers.host)) { json(response, 403, { error: "host_not_allowed" }); return true; }
      const path = url.pathname;
      const write = !["GET", "HEAD"].includes(request.method);
      const attachmentUpload = request.method === 'POST' && /^\/api\/(?:tasks|(?:communications\/chat_|runs\/run_)[A-Za-z0-9_-]+)\/attachments$/.test(path) && /^application\/octet-stream(?:;|$)/i.test(request.headers['content-type'] || '');
      if (write && (!originSet.has(request.headers.origin) || new URL(request.headers.origin).host !== request.headers.host || (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] || "") && !attachmentUpload))) {
        json(response, 403, { error: "same_origin_json_required" }); return true;
      }
      const refresh = tokenFrom(request,refreshCookieName);
      if (refresh && tokenFrom(request) && !cliGrants.has(digest(tokenFrom(request)))) {
        const pair = tokens.renew(refresh,undefined,tokenFrom(request));
        if (pair && pair.token !== tokenFrom(request)) {
          request.headers.cookie = (request.headers.cookie || "").split(";").filter(item => !item.trim().startsWith(sessionCookieName+"=")).concat(sessionCookieName+"="+pair.token).join("; ");
          response.setHeader("Set-Cookie", cookie(sessionCookieName,pair.token,Math.ceil((pair.expiresAt-now())/1000),origins.find(value => new URL(value).host === request.headers.host)));
        }
      }
      if (request.method === "GET" && path === "/api/auth/bootstrap-status") {
        json(response, 200, { available: bootstrapEnabled(), configured: Boolean(account()) }); return true;
      }
      if (request.method === "GET" && path === "/setup") {
        if (!bootstrapEnabled() || !bootstrapHeaderAuthorized(request)) { json(response, 404, { error: "not_found" }); return true; }
        response.setHeader("Set-Cookie", issueBootstrapCookie(`http://${request.headers.host}`));
        response.writeHead(303, { Location: "/setup.html" }); response.end(); return true;
      }
      if (request.method === "GET" && ["/setup.html", "/setup.js"].includes(path)) {
        if (!bootstrapEnabled() || !bootstrapAuthorized(request)) { json(response, 404, { error: "not_found" }); return true; }
        return false;
      }
      if (request.method === "POST" && path === "/api/auth/bootstrap") {
        if (!bootstrapEnabled() || !bootstrapAuthorized(request)) { json(response, 404, { error: "not_found" }); return true; }
        let input;
        try { input = await credentials(request); await createInitialAdministrator(input?.username, input?.password); }
        catch (error) {
          if (error.message === "管理员已设置") revokeBootstrapSession();
          json(response, error.message === "管理员已设置" ? 409 : 400, { error: error.message === "管理员已设置" ? "管理员已设置，请使用登录入口" : error.message || "无效初始化请求" }); return true;
        }
        revokeBootstrapSession();
        json(response, 201, issueSession(request, response, request.headers.origin, [cookie(bootstrapCookieName, "", 0, request.headers.origin)])); return true;
      }
      if (request.method === "POST" && path === "/api/auth/login") {
        if (!consumeAttempt(request.socket.remoteAddress || "unknown")) { response.setHeader("Retry-After", "900"); json(response, 429, { error: "尝试过于频繁，请 15 分钟后重试" }); return true; }
        const admin = account();
        if (!admin) { json(response, 503, { error: "管理员尚未设置。请在客户端选择「导航 → 首页 / 重新连接」，继续应用内首次设置。" }); return true; }
      }
      if (await authWrites.dispatch({ request, response, pathname: path, searchParams: url.searchParams })) return true;
      // Pre-auth pages render brand assets too; icons/vendor are inert presentation files.
      // The interface translator module is equally inert; its catalog comes from the desktop
      // preload, so login and setup appear in the operator's language.
      if (request.method === "GET" && (["/login", "/workspace-choice.js", "/login.js", "/login.css", "/api/health", "/client/i18n.mjs"].includes(path) || path.startsWith("/icons/") || path.startsWith("/vendor/"))) return false;
      const current = session(request);
      if (!current) {
        if (path.startsWith("/api/")) json(response, 401, { error: "authentication_required" });
        else { response.writeHead(303, { Location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` }); response.end(); }
        return true;
      }
      if (path === "/api/auth/cli-session" && request.method === "POST") {
        const parentHash = digest(tokenFrom(request));
        if (cliGrants.has(parentHash)) { json(response, 403, { error: "客户端会话才能签发 CLI 授权" }); return true; }
        const parentId = tokens.access(tokenFrom(request)).id;
        for (const [hash, item] of cliGrants) if (item.expiresAt <= now() || !db.prepare("SELECT 1 FROM token_sessions WHERE id=?").get(item.parentId)) cliGrants.delete(hash);
        let grant = [...cliGrants.values()].find(item => item.parentHash === parentHash);
        if (!grant) {
          grant = { parentHash, parentId, expiresAt:current.expiresAt, token: randomBytes(32).toString("hex") };
          cliGrants.set(digest(grant.token), grant);
        }
        json(response, 200, { cookie: `${sessionCookieName}=${grant.token}`, expiresAt: current.expiresAt }); return true;
      }
      if (path === "/api/auth/session" && request.method === "GET") { json(response, 200, current); return true; }
      return false;
    }
  };
}
