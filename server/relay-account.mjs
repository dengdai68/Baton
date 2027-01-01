import { createServer } from 'node:https';
import { createHash, createPrivateKey, createPublicKey, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isIP } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { sessionTokens, sessionLifetime } from './session-tokens.mjs';
import { connectRelay } from './relay-connector.mjs';
import { workspaceRelayUrl } from './workspace-config.mjs';
import { publicPin, relayOrigin } from '../relay/wire.mjs';
import { auth as authContracts } from '../client/contracts/auth.mjs';
import { checkedInput } from './http/router.mjs';
import { deviceApiAllowed } from './workspace-http.mjs';
import { configDirs, configDirPrefixes } from './storage-layout.mjs';

const id = () => randomBytes(16).toString('hex');
const digest = text => createHash('sha256').update(text).digest();
const inviteLifetime = 600000;
// A removed phone keeps reaching its Mac for a while, so it is told "removed" instead of "offline".
const revokedLifetime = 7*86400000, routeLimit = 1024;

function readServiceIdentity(dir) {
  const key = readFileSync(join(dir,'key.pem'));
  const certPath = join(dir,'cert.pem');
  const cert = readFileSync(certPath);
  const leaf = new X509Certificate(cert);
  try {
    const pub = leaf.publicKey;
    const named = createPublicKey({key:pub.export({format:'jwk'}), format:'jwk'});
    if (pub.export({type:'spki',format:'der'}).equals(named.export({type:'spki',format:'der'}))) return {key, cert};
  } catch (error) {
    if (error.code !== 'ERR_OSSL_X509_PUBLIC_KEY_DECODE_ERROR') throw error;
  }

  // macOS LibreSSL previously emitted explicit curve parameters for Baton.
  // Reissue only our own self-signed P-256 leaf, retaining the stored private key.
  const privateKey = createPrivateKey(key);
  if (privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1' || leaf.subject !== 'CN=Baton' ||
      leaf.issuer !== leaf.subject || !leaf.verify(createPublicKey(privateKey))) throw Error('Relay 证书与 Mac 身份不匹配');
  const namedKey = createPrivateKey({key:privateKey.export({format:'jwk'}), format:'jwk'});
  const temp = mkdtempSync(join(dir,'.renew-'));
  try {
    const pem = join(temp,'key.pem'), out = join(temp,'cert.pem');
    writeFileSync(pem, namedKey.export({type:'pkcs8',format:'pem'}), {mode:0o600});
    execFileSync('openssl', ['req','-new','-x509','-key',pem,'-subj','/CN=Baton','-days','3650','-out',out],
      {stdio:'ignore', timeout:15000});
    const renewed = readFileSync(out);
    if (!new X509Certificate(renewed).checkPrivateKey(namedKey)) throw Error('Relay 证书签发失败');
    renameSync(out, certPath);
    return {key, cert:renewed};
  } finally { rmSync(temp, {recursive:true, force:true}); }
}

export function serviceIdentity(root) {
  const dir = join(root, configDirs.relayIdentity);
  if (!existsSync(dir)) {
    mkdirSync(root, {recursive:true, mode:0o700});
    const temp = mkdtempSync(join(root, configDirPrefixes.relayKey));
    try {
      execFileSync('openssl', ['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-pkeyopt','ec_param_enc:named_curve','-nodes',
        '-subj','/CN=Baton','-days','3650','-keyout',join(temp,'key.pem'),'-out',join(temp,'cert.pem')], {stdio:'ignore',timeout:15000});
      chmodSync(join(temp,'key.pem'), 0o600);
      renameSync(temp, dir);
    } catch (error) { if (!existsSync(dir)) throw error; }
    finally { rmSync(temp, {recursive:true, force:true}); }
  }
  return readServiceIdentity(dir);
}

export function relayAccount({root, account, api, readJson, sendJson, name, tlsOptions, relayUrl = '', relayConfigError = null, onDeviceRevoked = () => {}}) {
  const path = join(root, 'relay-access.sqlite');
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS relay_preferences(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS channel_addresses(id TEXT PRIMARY KEY, address TEXT NOT NULL, source TEXT);
    CREATE TABLE IF NOT EXISTS invitations(id TEXT PRIMARY KEY, owner TEXT NOT NULL, hash BLOB NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY, owner TEXT NOT NULL, device TEXT NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL, invitation TEXT NOT NULL, lastSeen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS revoked(id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);`);
  try { db.exec('ALTER TABLE channel_addresses ADD COLUMN source TEXT'); } catch { /* column already present */ }
  const identity = serviceIdentity(root), pin = publicPin(identity.cert);
  let connector, connectedOrigin;
  const sessions = sessionTokens(db), streams = new Map();
  const owner = () => account()?.version;
  let configuredOrigin, configError;
  function configure(url, error = null) {
    configuredOrigin = '';
    configError = error;
    try { if (url) configuredOrigin = relayOrigin(url); }
    catch { configError = 'BATON_RELAY_URL 无效'; }
  }
  configure(relayUrl, relayConfigError);
  const saved = db.prepare('SELECT enabled FROM relay_preferences WHERE id=1').get();
  let enabled = saved ? Boolean(saved.enabled) : Boolean(relayUrl || configError);
  const origin = () => configuredOrigin;
  function setEnabled(value) {
    if (typeof value !== 'boolean') throw Error('enabled 必须是布尔值');
    transaction(() => {
      db.prepare('INSERT OR REPLACE INTO relay_preferences VALUES (1,?)').run(Number(value));
      if (!value) db.exec('DELETE FROM invitations');
    });
    enabled = value;
    if (enabled) {
      // The resident service can outlive both the settings file and the desktop window.
      try { configure(workspaceRelayUrl(root)); }
      catch (error) { configure('', error.message); }
    }
    return settings();
  }
  const liveRoutes = () => {
    const now = Date.now();
    db.prepare('DELETE FROM invitations WHERE expires<=?').run(now);
    db.prepare('DELETE FROM revoked WHERE expires<=?').run(now);
    db.prepare('INSERT OR IGNORE INTO revoked SELECT id,owner,? FROM channels WHERE created<=?').run(now+revokedLifetime, now-sessionLifetime);
    db.prepare('DELETE FROM channels WHERE created<=?').run(now-sessionLifetime);
    return db.prepare(`SELECT id,expires FROM invitations WHERE owner=? UNION ALL SELECT id,0 AS expires FROM channels WHERE owner=?`).all(owner() || '',owner() || '');
  };
  const activeRoutes = () => {
    const live = liveRoutes();
    return live.concat(db.prepare('SELECT id,expires FROM revoked WHERE owner=? ORDER BY expires DESC LIMIT ?')
      .all(owner() || '', Math.max(0, routeLimit - live.length)));
  };
  function connect() {
    const url = enabled ? origin() : '';
    if (url === connectedOrigin && connector) return;
    connector?.close(); connector = null; connectedOrigin = url;
    if (url) connector = connectRelay(url, {...identity, ...tlsOptions}, activeRoutes, accept);
  }
  function settings() {
    connect();
    return {enabled, account:account()?.name, origin:origin() || '', pin, online:connector?.online || false, registered:connector?.ready || false, error:configError || connector?.error || null,
      devices:db.prepare("SELECT c.id,label,created,invitation,lastSeen,address AS lastAddress,'relay' AS access FROM channels c LEFT JOIN channel_addresses a ON c.id=a.id WHERE owner=? AND c.id IN (SELECT id FROM token_sessions WHERE expires>?) ORDER BY created DESC").all(owner() || '', Date.now())};
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  async function invite() {
    if (!connector?.ready || !origin()) throw Error('Relay 尚未连接，请检查服务地址和连接');
    if (liveRoutes().length >= routeLimit) throw Error('通道和邀请数量已达上限');
    const route = id(), token = randomBytes(32).toString('base64url'), expires = Date.now() + inviteLifetime;
    db.prepare('INSERT INTO invitations (id,owner,hash,expires) VALUES (?,?,?,?)').run(route, owner(), digest(token), expires);
    const issuingConnector = connector;
    connector.sync();
    // Return a usable address only after the Relay has acknowledged its route.
    for (let i=0; i<100 && connector === issuingConnector && !connector.ready; i++) await new Promise(resolve => setTimeout(resolve,50));
    if (connector !== issuingConnector || !connector.ready) throw Error('Relay 登记邀请超时，请重试');
    const link = new URL('baton://pair');
    const endpoint = new URL(origin());
    const address = endpoint.protocol === 'http:' ? {v:'2', relay:endpoint.origin} : {v:'1', relay:endpoint.host};
    link.search = new URLSearchParams({...address, r:route, fp:pin, t:token}).toString();
    return {link:link.href, expires};
  }
  function revoke(route,replyStream) {
    transaction(() => {
      if (db.prepare('DELETE FROM channels WHERE id=? AND owner=?').run(route, owner() || '').changes)
        db.prepare('INSERT OR REPLACE INTO revoked VALUES (?,?,?)').run(route, owner(), Date.now()+revokedLifetime);
      sessions.revoke(route);
      db.prepare('DELETE FROM channel_addresses WHERE id=?').run(route);
    });
    onDeviceRevoked(route);
    for (const stream of streams.get(route) || []) if (stream !== replyStream) stream.destroy();
    connector?.sync();
  }
  function accept(route, stream, address) {
    if (!enabled) return stream.destroy();
    const open = streams.get(route) || new Set();
    open.add(stream); streams.set(route, open);
    stream.once('close', () => {open.delete(stream); if (!open.size) streams.delete(route);});
    const inner = createServer({...identity, minVersion:'TLSv1.3', requestCert:true, rejectUnauthorized:false,
      handshakeTimeout:10000, requestTimeout:300000}, async (req,res) => {
      res.setHeader('Cache-Control','no-store');
      const reject = (status, error) => sendJson(res,status,{error});
      try {
        const cert = req.socket.getPeerCertificate().raw;
        if (!cert || !owner() || origin() !== connectedOrigin) return reject(401,'请重新配对');
        const device = publicPin(cert);
        const url = new URL(req.url,'https://baton.invalid');
        if (url.pathname === '/relay/redeem' && req.method === 'POST') {
          const data = await readJson(req,4096);
          const channel = id();
          // The phone reports its own address; the Relay-observed peer address is
          // only a fallback (a Dockerised Relay behind NAT sees its gateway).
          const reported = typeof data.address === 'string' && isIP(data.address) ? data.address : null;
          const replaced = [];
          const paired = transaction(() => {
            const invite = db.prepare('SELECT * FROM invitations WHERE id=? AND owner=? AND expires>?').get(route,owner(),Date.now());
            if (!invite) return false;
            if (typeof data.t !== 'string' || !timingSafeEqual(invite.hash,digest(data.t))) {
              if (invite.attempts >= 4) db.prepare('DELETE FROM invitations WHERE id=?').run(route);
              else db.prepare('UPDATE invitations SET attempts=attempts+1 WHERE id=?').run(route);
              return false;
            }
            db.prepare('DELETE FROM invitations WHERE id=?').run(route);
            const label = String(data.device || 'Baton Mobile').replace(/[\x00-\x1f\x7f]/g,'').slice(0,60);
            // Re-pairing the same device (same certificate key) replaces its earlier
            // channel instead of listing the phone twice; old tokens stop working.
            for (const old of db.prepare('SELECT id FROM channels WHERE owner=? AND device=?').all(owner() || '',device)) {
              db.prepare('DELETE FROM channels WHERE id=?').run(old.id);
              db.prepare('INSERT OR REPLACE INTO revoked VALUES (?,?,?)').run(old.id,owner(),Date.now()+revokedLifetime);
              sessions.revoke(old.id);
              db.prepare('DELETE FROM channel_addresses WHERE id=?').run(old.id);
              replaced.push(old.id);
            }
            db.prepare('INSERT INTO channels VALUES (?,?,?,?,?,?,?)').run(channel,owner(),device,label,Date.now(),route,Date.now());
            const shown = reported || address;
            if (shown) db.prepare('INSERT OR REPLACE INTO channel_addresses VALUES (?,?,?)').run(channel,shown,reported ? 'device' : 'relay');
            return sessions.issue(channel);
          });
          if (!paired) return reject(410,'配对链接无效、已使用或已过期');
          // Replaced channels are revoked like a removed device: drop their push registration and live streams.
          for (const old of replaced) {
            onDeviceRevoked(old);
            for (const stream of streams.get(old) || []) stream.destroy();
          }
          connector.sync();
          return sendJson(res,200,{...paired,channel,workspace:name(),mode:'local',user:account().name});
        }
        const row = db.prepare('SELECT device,lastSeen,created FROM channels WHERE id=? AND owner=?').get(route, owner());
        if (!row || row.device !== device || row.created <= Date.now()-sessionLifetime) return reject(401,'设备未获授权或已撤销');
        if (req.method === 'POST' && url.pathname === '/refresh') {
          const pair = sessions.renew((await readJson(req,4096))?.refreshToken,route);
          return pair ? sendJson(res,200,pair) : reject(401,'请重新登录');
        }
        const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization)?.[1];
        const valid = () => enabled && !stream.destroyed && sessions.access(token)?.id === route &&
          db.prepare('SELECT 1 FROM channels WHERE id=? AND owner=?').get(route,owner() || '');
        if (!valid()) return reject(401,'请重新登录');
        if (Date.now()-row.lastSeen > 60000) {
          db.prepare('UPDATE channels SET lastSeen=? WHERE id=?').run(Date.now(),route);
          // A device-reported address (X-Baton-Address) stays authoritative; the
          // Relay-observed peer address only fills in when the phone never sent one.
          const header = req.headers['x-baton-address'];
          const fresh = typeof header === 'string' && isIP(header) ? header : null;
          if (fresh) db.prepare("INSERT OR REPLACE INTO channel_addresses VALUES (?,?,'device')").run(route,fresh);
          else if (address) db.prepare("INSERT INTO channel_addresses VALUES (?,?,'relay') ON CONFLICT(id) DO UPDATE SET address=excluded.address WHERE channel_addresses.source IS NULL OR channel_addresses.source!='device'").run(route,address);
        }
        if (url.pathname === '/logout' && req.method === 'POST') {
          if (!checkedInput(res, await readJson(req, 4096), url.searchParams, authContracts.logout)) return;
          revoke(route,stream);
          res.setHeader('Connection','close');
          return sendJson(res,200,{ok:true});
        }
        if (req.method === 'GET' && url.pathname === '/api/settings/current-workspace')
          return sendJson(res,200,{name:name(),origin:origin(),username:account().name,deviceId:route,local:false});
        if (!['GET','HEAD','POST','PATCH','DELETE','PUT'].includes(req.method) || !deviceApiAllowed(req.method,url.pathname,'mobile'))
          return reject(403,'此操作仅可在 Mac 上进行');
        await api(req,res,url,{remote:true,sessionValid:valid,device:{source:'relay',id:route,scope:'mobile'}});
      } catch { if (!res.headersSent) reject(400,'请求处理失败'); else res.destroy(); }
    });
    inner.emit('connection',stream);
  }
  connect();
  // Delivery checks channel ownership even when the relay connection is offline.
  function pushDeviceValid(id) {
    return Boolean(db.prepare(`SELECT 1 FROM channels c JOIN token_sessions s ON s.id=c.id
      WHERE c.id=? AND c.owner=? AND c.created>? AND s.expires>?`).get(id,owner() || '',Date.now()-sessionLifetime,Date.now()));
  }
  return {settings, setEnabled, invite, revoke, pushDeviceValid, close() {connector?.close(); db.close();}};
}
