import { createHash, sign, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

export const routePattern = /^[a-f0-9]{32}$/;
export const routeHost = route => route + '.baton.invalid';
export function publicPin(cert) {
  return createHash('sha256').update(new X509Certificate(cert).publicKey.export({type:'spki',format:'der'})).digest('hex');
}

export function relayOrigin(input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || url.port === '0') throw Error('请输入 Relay 的 HTTP 或 HTTPS 地址');
  return url.origin;
}

// Control sockets carry bounded JSON lines. Data sockets carry only inner TLS bytes.
export function readMessages(socket, handle) {
  let pending = '';
  socket.on('data', chunk => {
    pending += chunk;
    try {
      for (;;) {
        const end = pending.indexOf('\n');
        if (end > 131072 || (end < 0 && pending.length > 131072)) throw Error();
        if (end < 0) break;
        const value = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        handle(value);
      }
    } catch { socket.destroy(); }
  });
}
export function sendMessage(socket, value) {
  if (socket.writableLength > 131072) return socket.destroy();
  socket.write(JSON.stringify(value) + '\n');
}

// Only control and attach streams prove ownership of a Mac routing key.
export const hostTunnel = target => target === 'control.baton.invalid:443' || /^[a-f0-9]{32}\.attach\.invalid:443$/.test(target);
export const challengeBody = (target, nonce) => Buffer.from('Baton relay route owner v1\n' + target + '\n' + nonce);

export async function openTunnel(origin, authority, options = {}) {
  const endpoint = new URL(relayOrigin(origin));
  try { return await connect(endpoint, authority, options); }
  catch (error) {
    if (!hostTunnel(authority) || !options.key || !options.cert || !error.challenge) throw error;
    const nonce = error.challenge;
    const pub = new X509Certificate(options.cert).publicKey.export({type:'spki', format:'der'});
    const signature = sign('sha256',challengeBody(authority,nonce),options.key);
    return connect(endpoint, authority, options, 'Baton ' + [nonce,pub.toString('base64url'),signature.toString('base64url')].join('.'));
  }
}

function connect(endpoint, authority, options, proof) {
  return new Promise((resolve, reject) => {
    const host = endpoint.hostname.replace(/^\[|\]$/g, '');
    const secure = endpoint.protocol === 'https:';
    const tls = secure ? {...options, servername:isIP(host) ? '' : host,
      checkServerIdentity:(_,cert) => checkServerIdentity(host,cert), minVersion:'TLSv1.3'} : {};
    const headers = {Connection:'Upgrade', Upgrade:'baton-tunnel'};
    if (proof) headers['Baton-Proof'] = proof;
    const req = (secure ? httpsRequest : httpRequest)(endpoint, {...tls, agent:false, method:'GET', path:'/tunnel/'+authority, headers});
    req.setTimeout(12000, () => req.destroy(Error('Relay 连接超时')));
    req.on('error', reject);
    req.on('response', res => {
      const error = Error('Relay HTTP '+res.statusCode);
      const nonce = res.headers['baton-challenge'];
      if (res.statusCode === 401 && typeof nonce === 'string' && /^[a-f0-9]{64}$/.test(nonce)) error.challenge = nonce;
      res.resume(); reject(error);
    });
    req.on('upgrade', (res, socket, head) => {
      socket.setTimeout(0);
      socket.on('error', () => socket.destroy());
      if (res.statusCode !== 101 || res.headers.upgrade?.toLowerCase() !== 'baton-tunnel') {
        socket.destroy(); reject(Error('Relay upgrade failed')); return;
      }
      if (head.length) socket.unshift(head);
      resolve(socket);
    });
    req.end();
  });
}
