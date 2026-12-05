import { createServer as createHttpsServer } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { challengeBody, hostTunnel, publicPin, readMessages, routePattern, sendMessage } from './wire.mjs';

export function createRelay({protocol = 'https', cert, key}) {
  if (!['https','http'].includes(protocol)) throw Error('Relay protocol must be http or https');
  const secure = protocol === 'https';
  if (secure && (!cert || !key) || !secure && (cert || key)) throw Error('Only an HTTPS Relay takes a certificate and key');
  const controls = new Map(), challenges = new Map();
  const routes = new Map(), waiting = new Map(), sockets = new Set();
  const limits = {headersTimeout:10000, maxHeaderSize:8192};
  function readiness(req, res) {
    if (!['GET', 'HEAD'].includes(req.method) || !['/', '/healthz'].includes(req.url)) return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
    res.end(JSON.stringify({service:'baton-relay', status:'ready'}) + '\n');
  }
  const server = secure ? createHttpsServer({...limits, cert, key, requestCert:true, rejectUnauthorized:false, minVersion:'TLSv1.3'}, readiness)
    : createHttpServer(limits, readiness);
  server.maxConnections = 2048;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const reply = (socket, code) => socket.end('HTTP/1.1 ' + code + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  const upgraded = new WeakSet();
  const ok = socket => socket.write(upgraded.has(socket)
    ? 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: baton-tunnel\r\n\r\n'
    : 'HTTP/1.1 200 Connection Established\r\n\r\n');
  function httpOwner(req, socket, target) {
    const proof = upgraded.has(socket) ? req.headers['baton-proof'] : req.headers['proxy-authorization'];
    if (!proof) {
      if (challenges.size >= 1024) { reply(socket,'503 Busy'); return; }
      const nonce = randomBytes(32).toString('hex');
      const timer = setTimeout(() => challenges.delete(nonce),10000).unref();
      challenges.set(nonce,{target,timer});
      if (upgraded.has(socket)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nBaton-Challenge: '+nonce+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Baton ' + nonce + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const match = /^Baton ([a-f0-9]{64})\.([a-zA-Z0-9_-]{1,256})\.([a-zA-Z0-9_-]{1,128})$/.exec(proof);
    const entry = match && challenges.get(match[1]);
    if (entry && entry.target === target) {
      challenges.delete(match[1]); clearTimeout(entry.timer);
      try {
        const key = createPublicKey({key:Buffer.from(match[2],'base64url'),type:'spki',format:'der'});
        if (key.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
            verify('sha256',challengeBody(target,match[1]),key,Buffer.from(match[3],'base64url'))) {
          return createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
        }
      } catch { /* Malformed public key. */ }
    }
    reply(socket,'403 Forbidden');
  }
  server.on('upgrade', (req, socket, head) => {
    const match = /^\/tunnel\/([a-z0-9.]+:443)$/.exec(req.url);
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'baton-tunnel' || !match) return reply(socket,'400 Bad Request');
    upgraded.add(socket);
    req.url = match[1];
    server.emit('connect',req,socket,head);
  });
  server.on('connect', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (head.length) socket.unshift(head);
    const target = req.url.toLowerCase();
    let owner;
    if (hostTunnel(target)) {
      if (secure && !upgraded.has(socket)) {
        const cert = socket.getPeerCertificate().raw;
        if (!cert) return reply(socket,'403 Forbidden');
        owner = publicPin(cert);
      } else {
        owner = httpOwner(req,socket,target);
        if (!owner) return;
      }
    }
    if (target === 'control.baton.invalid:443') {
      // A reconnecting Baton replaces its own stale control socket (sleep, network switch).
      for (const [previous, pin] of controls) if (pin === owner) previous.destroy();
      const owned = new Map(), active = new Set();
      const peer = {socket, owner, active};
      controls.set(socket,owner);
      socket.once('end', () => socket.destroy());
      ok(socket);
      socket.setTimeout(75000, () => socket.destroy());
      readMessages(socket, msg => {
        if (msg.ping === true) return sendMessage(socket, {pong:true});
        if (!Array.isArray(msg.routes) || msg.routes.length > 1024) throw Error();
        const next = new Map();
        for (const {id, expires} of msg.routes) {
          if (!routePattern.test(id) || !Number.isSafeInteger(expires) || expires < 0) throw Error();
          const previous = routes.get(id);
          if (previous && previous.peer !== peer && previous.peer.owner !== owner) throw Error();
          next.set(id, {peer, expires});
        }
        for (const id of owned.keys()) if (!next.has(id) && routes.get(id)?.peer === peer) routes.delete(id);
        owned.clear();
        for (const [id, item] of next) { routes.set(id, item); owned.set(id, item); }
        sendMessage(socket, {registered:msg.revision});
      });
      socket.on('close', () => {
        controls.delete(socket);
        for (const id of owned.keys()) if (routes.get(id)?.peer === peer) routes.delete(id);
        for (const s of active) s.destroy();
      });
      return;
    }
    const attach = /^([a-f0-9]{32})\.attach\.invalid:443$/.exec(target);
    if (attach) {
      const client = waiting.get(attach[1]);
      if (!client || !owner || owner !== client.peer.owner) return reply(socket,'403 Forbidden');
      waiting.delete(attach[1]);
      clearTimeout(client.timer);
      if (client.socket.destroyed || routes.get(client.route)?.peer !== client.peer) return reply(socket,'404 Not Found');
      ok(socket); ok(client.socket);
      client.socket.pipe(socket).pipe(client.socket);
      socket.once('close', () => client.socket.destroy());
      client.socket.once('close', () => socket.destroy());
      return;
    }
    const route = /^([a-f0-9]{32})\.baton\.invalid:443$/.exec(target)?.[1];
    const item = routes.get(route);
    if (!item || (item.expires && item.expires <= Date.now())) return reply(socket, '404 Not Found');
    if (item.peer.active.size >= 128 || waiting.size >= 512) return reply(socket, '503 Busy');
    const id = randomBytes(16).toString('hex');
    const timer = setTimeout(() => socket.destroy(), 10000);
    waiting.set(id, {socket, route, peer:item.peer, timer});
    item.peer.active.add(socket);
    socket.once('close', () => { waiting.delete(id); clearTimeout(timer); item.peer.active.delete(socket); });
    sendMessage(item.peer.socket, {open:id, route, address:socket.remoteAddress});
  });
  server.shutdown = () => {
    for (const entry of challenges.values()) clearTimeout(entry.timer);
    challenges.clear();
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => server.close(resolve));
  };
  return server;
}

// Resolve symlinks (for example /tmp on macOS) so the command line entry is always recognized.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [configFile] = process.argv.slice(2);
  if (!configFile) throw Error('用法: node relay/server.mjs /path/to/relay.json');
  const conf = JSON.parse(readFileSync(configFile));
  if (Object.hasOwn(conf,'allow')) throw Error('Relay 已取消接入名单，请移除配置中的 allow 字段后启动');
  const protocol = conf.protocol ?? (conf.key || conf.cert ? 'https' : 'http');
  const server = createRelay({protocol, key:conf.key && readFileSync(conf.key), cert:conf.cert && readFileSync(conf.cert)});
  server.listen(conf.port ?? 9583, conf.bind ?? '0.0.0.0', () => console.log('Baton Relay listening on port ' + server.address().port));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void server.shutdown(); });
}
