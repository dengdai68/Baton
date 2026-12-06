import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:tls';
import { openTunnel, publicPin, routeHost } from '../relay/wire.mjs';

export async function call(url, ca, key, target, path, data, token, method = data ? 'POST' : 'GET', extraHeaders = []) {
  const stream = await openTunnel(url,routeHost(target.r)+':443',{ca});
  const phone = connect({...key,socket:stream,rejectUnauthorized:false,minVersion:'TLSv1.3'});
  try {
    await once(phone,'secureConnect');
    assert.equal(publicPin(phone.getPeerCertificate().raw),target.fp);
    const body = Buffer.isBuffer(data) ? data : data ? JSON.stringify(data) : '';
    const type = Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json';
    const headers = [method+' '+path+' HTTP/1.1','Host: '+routeHost(target.r),'Connection: close','Content-type: '+type,'Content-length: '+Buffer.byteLength(body)];
    if (token) headers.push('Authorization: Bearer '+token);
    headers.push(...extraHeaders);
    phone.write(headers.join('\r\n')+'\r\n\r\n');
    if (body.length) phone.write(body);
    let result='';
    for await(const chunk of phone) {
      result+=chunk;
      if (path === '/api/workspace/events' && result.includes('data: {"ready":true}\n\n')) break;
    }
    const status = Number(result.match(/^HTTP\/1\.1 (\d+)/)?.[1]);
    const payload = result.match(/\{[^\r\n]*\}/)?.[0];
    return {status,...JSON.parse(payload || '{}')};
  } finally {phone.destroy(); stream.destroy();}
}
