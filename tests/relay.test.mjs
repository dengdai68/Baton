import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createSecureContext } from 'node:tls';
import { createHash, createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto';
import { createRelay } from '../relay/server.mjs';
import { publicPin, openTunnel, readMessages, routeHost, sendMessage } from '../relay/wire.mjs';
import { call } from './relay-client.mjs';
import { relayAccount, serviceIdentity } from '../server/relay-account.mjs';

test('Mac identities use named P-256 and repair a legacy certificate without rotating its key', t => {
  const root = mkdtempSync(join(tmpdir(),'baton-relay-identity-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const fresh = serviceIdentity(root);
  const namedSpki = key => createPublicKey({key:createPrivateKey(key).export({format:'jwk'}),format:'jwk'}).export({type:'spki',format:'der'});
  assert.deepEqual(new X509Certificate(fresh.cert).publicKey.export({type:'spki',format:'der'}), namedSpki(fresh.key));
  assert.deepEqual(serviceIdentity(root), fresh);

  const dir = join(root,'relay-identity'), keyPath = join(dir,'key.pem'), certPath = join(dir,'cert.pem');
  execFileSync('openssl',['req','-new','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
    '-pkeyopt','ec_param_enc:explicit','-nodes','-subj','/CN=Baton','-days','2','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
  const legacyKey = readFileSync(keyPath), legacyCert = readFileSync(certPath);
  writeFileSync(keyPath, fresh.key);
  assert.throws(() => serviceIdentity(root), /身份不匹配/);
  assert.deepEqual(readFileSync(certPath), legacyCert);
  writeFileSync(keyPath, legacyKey);
  const repaired = serviceIdentity(root);
  assert.deepEqual(readFileSync(keyPath), legacyKey);
  assert.deepEqual(repaired.key, legacyKey);
  assert.notDeepEqual(repaired.cert, legacyCert);
  assert.deepEqual(new X509Certificate(repaired.cert).publicKey.export({type:'spki',format:'der'}), namedSpki(legacyKey));
  createSecureContext(repaired);
  assert.deepEqual(serviceIdentity(root), repaired);
});

function relayFixture(root) {
  const keyFile = join(root,'key.pem'), certFile = join(root,'cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-subj','/CN=localhost',
    '-addext','subjectAltName=DNS:localhost,IP:127.0.0.1','-keyout',keyFile,'-out',certFile],{stdio:'ignore'});
  return {key:readFileSync(keyFile),cert:readFileSync(certFile)};
}
function accountFixture(root, ca, username, relayUrl, onDeviceRevoked) {
  mkdirSync(root,{recursive:true});
  return relayAccount({root, relayUrl, tlsOptions:{ca}, onDeviceRevoked, name:()=>username+' workspace',account:()=>({version:'v1',name:username}),
    async readJson(req) {let value='';for await(const chunk of req) value+=chunk;return JSON.parse(value);},
    sendJson(res,status,payload) {res.writeHead(status,{'content-type':'application/json','connection':'close'});res.end(JSON.stringify(payload));},
    async api(req,res) {
      if (req.url === '/api/runs/run_test/attachments') {
        const hash = createHash('sha256');
        for await (const chunk of req) hash.update(chunk);
        res.end(JSON.stringify({hash:hash.digest('hex')}));
      } else if (req.url === '/api/workspace/events') {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        res.write('event: ready\ndata: {"ready":true}\n\n');
        // Leave the stream open. The phone must see the event before disconnecting.
      } else res.end(JSON.stringify({user:username}));
    }});

}
async function online(account) {
  for (let i=0; i<150; i++) {
    if (account.settings().registered) return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error('registration timeout ' + account.settings().error);
}
for (const protocol of ['https','http']) test(protocol + ': two Baton hosts share one relay, credentials and live routes are isolated', {timeout:40000}, async t => {
  const root=mkdtempSync(join(tmpdir(),'baton-relay-test-'));
  const outer=relayFixture(root);
  let relay=createRelay(protocol === 'https' ? outer : {protocol});
  const start=async port=>{relay.listen(port,'127.0.0.1');await once(relay,'listening');};
  await start(0);
  const port=relay.address().port, url=protocol+'://127.0.0.1:'+port;
  const a=accountFixture(join(root,'A'),outer.cert,'Alice',url), b=accountFixture(join(root,'B'),outer.cert,'Bob',url);
  t.after(async()=>{a.close();b.close();await relay.shutdown();rmSync(root,{recursive:true,force:true});});
  await Promise.all([online(a),online(b)]);
  const d1=serviceIdentity(join(root,'phone1')),d2=serviceIdentity(join(root,'phone2'));
  await assert.rejects(openTunnel(url,'control.baton.invalid:443',{ca:outer.cert}),/401/);
  const invite=async account=>Object.fromEntries(new URL((await account.invite()).link).searchParams);
  const send=(key,target,path,data,token)=>call(url,outer.cert,key,target,path,data,token);
  const expired=await invite(a);
  const access=new DatabaseSync(join(root,'A','relay-access.sqlite'));
  try {access.prepare('UPDATE invitations SET expires=0 WHERE id=?').run(expired.r);} finally {access.close();}
  // The Mac rechecks the deadline even when the Relay still knows the route.
  const denied=await Promise.allSettled([send(d1,expired,'/relay/redeem',{t:expired.t})]);
  assert.ok(denied[0].status==='rejected' || denied[0].value.status===410);
  assert.equal(a.settings().devices.length,0);
  const link=await invite(a);
  assert.equal(link.v, protocol === 'http' ? '2' : '1');
  assert.equal(link.relay, protocol === 'http' ? url : new URL(url).host);
  await assert.rejects(send(d1,{...link,fp:'wrong'},'/relay/redeem',{t:link.t}));
  const bad=await send(d1,link,'/relay/redeem',{t:'forged'});
  assert.equal(bad.status,410);
  const compete=await Promise.allSettled([d1,d2].map(key=>send(key,link,'/relay/redeem',{t:link.t})));
  const winners=compete.flatMap((x,i)=>x.status==='fulfilled' && x.value.status===200 ? [i] : []);
  assert.equal(winners.length,1);
  const first=compete[winners[0]].value, key=[d1,d2][winners[0]], other=[d2,d1][winners[0]];
  await online(a);
  await assert.rejects(send(key,link,'/relay/redeem',{t:link.t}),/404/);
  const channel={r:first.channel,fp:link.fp};
  assert.equal((await send(key,channel,'/api/tasks',null,first.token)).user,'Alice');
  const upload = Buffer.alloc(20*1024*1024,0xa5);
  const received = await send(key,channel,'/api/runs/run_test/attachments',upload,first.token);
  assert.equal(received.hash,createHash('sha256').update(upload).digest('hex'));
  assert.equal((await send(key,channel,'/api/workspace/events',null,first.token)).ready,true);
  assert.equal((await send(other,channel,'/api/tasks',null,first.token)).status,401);
  const second=await invite(a), two=await send(other,second,'/relay/redeem',{t:second.t});
  const third=await invite(b), bob=await send(key,third,'/relay/redeem',{t:third.t});
  await Promise.all([online(a),online(b)]);
  a.revoke(first.channel);await online(a);
  // The removed phone still reaches its Mac and learns it was removed, not that the Mac is offline.
  assert.equal((await send(key,channel,'/refresh',{refreshToken:first.refreshToken})).status,401);
  assert.equal((await send(key,channel,'/api/tasks',null,first.token)).status,401);
  const alive={r:two.channel,fp:second.fp}, separate={r:bob.channel,fp:third.fp};
  assert.equal((await send(other,alive,'/api/tasks',null,two.token)).user,'Alice');
  assert.equal((await send(key,separate,'/api/tasks',null,bob.token)).user,'Bob');
  await relay.shutdown();
  relay=createRelay(protocol === 'https' ? outer : {protocol});await start(port);
  await new Promise(resolve=>setTimeout(resolve,100));
  await Promise.all([online(a),online(b)]);
  assert.equal((await send(other,alive,'/refresh',{refreshToken:bob.refreshToken})).status,401);
  assert.equal((await send(other,alive,'/refresh',{refreshToken:two.refreshToken})).token,two.token);
  a.revoke(two.channel);
  assert.equal((await send(key,separate,'/refresh',{refreshToken:bob.refreshToken})).token,bob.token);
  b.revoke(bob.channel);
  assert.equal((await send(key,separate,'/api/tasks',null,bob.token)).status,401);
});

test('a re-paired phone replaces its earlier channel, and its reported address wins over the Relay peer address', {timeout:20000}, async t => {
  const root=mkdtempSync(join(tmpdir(),'baton-relay-repair-'));
  const outer=relayFixture(root);
  const relay=createRelay(outer);
  relay.listen(0,'127.0.0.1');await once(relay,'listening');
  const url='https://127.0.0.1:'+relay.address().port;
  const revoked=[];
  const a=accountFixture(join(root,'A'),outer.cert,'Alice',url,id=>revoked.push(id));
  t.after(async()=>{a.close();await relay.shutdown();rmSync(root,{recursive:true,force:true});});
  await online(a);
  const phone=serviceIdentity(join(root,'phone'));
  const invite=async()=>Object.fromEntries(new URL((await a.invite()).link).searchParams);
  const age=()=>{const db=new DatabaseSync(join(root,'A','relay-access.sqlite'));try{db.prepare('UPDATE channels SET lastSeen=0').run();}finally{db.close();}};
  const first=await invite();
  const paired=await call(url,outer.cert,phone,first,'/relay/redeem',{t:first.t,device:'iPhone',address:'192.168.31.50'});
  assert.equal(paired.status,200);
  // The device-reported address is listed, not the Relay peer address (127.0.0.1 here; a Docker gateway in production).
  assert.deepEqual(a.settings().devices.map(d=>[d.label,d.lastAddress,d.access]),[['iPhone','192.168.31.50','relay']]);
  const channel={r:paired.channel,fp:first.fp};
  age();
  await call(url,outer.cert,phone,channel,'/api/tasks',null,paired.token,undefined,['X-Baton-Address: 10.0.0.8']);
  assert.equal(a.settings().devices[0].lastAddress,'10.0.0.8');
  age();
  await call(url,outer.cert,phone,channel,'/api/tasks',null,paired.token);
  assert.equal(a.settings().devices[0].lastAddress,'10.0.0.8');
  // Re-pairing the same device key replaces the earlier channel instead of listing the phone twice.
  await online(a);
  const again=await invite();
  const repaired=await call(url,outer.cert,phone,again,'/relay/redeem',{t:again.t,device:'iPhone'});
  assert.equal(repaired.status,200);
  const devices=a.settings().devices;
  assert.equal(devices.length,1);
  assert.notEqual(devices[0].id,paired.channel);
  assert.equal(devices[0].lastAddress,'127.0.0.1');
  // The replaced channel goes through the same revocation hook as a removed device (push registration dropped).
  assert.deepEqual(revoked,[paired.channel]);
  assert.equal((await call(url,outer.cert,phone,channel,'/api/tasks',null,paired.token)).status,401);
});

for (const protocol of ['https','http']) test(protocol + ': a reconnecting Baton replaces its stale control link; another Baton cannot take its routes', {timeout:20000}, async t => {
  const root=mkdtempSync(join(tmpdir(),'baton-relay-takeover-'));
  const outer=relayFixture(root), mac=serviceIdentity(join(root,'mac')), other=serviceIdentity(join(root,'other'));
  const relay=createRelay(protocol === 'https' ? outer : {protocol});
  relay.listen(0,'127.0.0.1');await once(relay,'listening');
  t.after(async()=>{await relay.shutdown();rmSync(root,{recursive:true,force:true});});
  const url=protocol+'://127.0.0.1:'+relay.address().port, route='a'.repeat(32);
  async function register(identity) {
    const socket=await openTunnel(url,'control.baton.invalid:443',{ca:outer.cert,...identity});
    const replies=[];readMessages(socket,msg=>replies.push(msg));
    sendMessage(socket,{revision:1,routes:[{id:route,expires:0}]});
    for (let i=0;i<100 && !replies.length && !socket.destroyed;i++) await new Promise(resolve=>setTimeout(resolve,20));
    return {socket,replies};
  }
  const stale=await register(mac);
  assert.deepEqual(stale.replies,[{registered:1}]);
  // The old socket is still open (sleep, network switch) when the same Mac dials again.
  const fresh=await register(mac);
  assert.deepEqual(fresh.replies,[{registered:1}]);
  for (let i=0;i<50 && !stale.socket.destroyed;i++) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(stale.socket.destroyed,true);
  await new Promise(resolve=>setTimeout(resolve,100));
  // Closing the replaced link must not drop the routes now owned by the new link.
  const opened=new Promise(resolve=>readMessages(fresh.socket,msg=>msg.open && resolve(msg)));
  const phone=openTunnel(url,routeHost(route)+':443',{ca:outer.cert}).catch(error=>error);
  assert.equal((await opened).route,route);
  const intruder=await register(other);
  assert.equal(intruder.replies.length,0);
  assert.equal(intruder.socket.destroyed,true);
  fresh.socket.destroy();
  await phone;
});

test('enabling remote access reads settings added or corrected after startup', async t => {
  const root=mkdtempSync(join(tmpdir(),'baton-relay-reload-'));
  const relay=createRelay({protocol:'http'});
  relay.listen(0,'127.0.0.1');
  await once(relay,'listening');
  const url='http://127.0.0.1:'+relay.address().port;
  const account=accountFixture(root,undefined,'Alice','');
  t.after(async()=>{account.close();await relay.shutdown();rmSync(root,{recursive:true,force:true});});
  const file=join(root,'setting.json');
  const configure=value=>writeFileSync(file,JSON.stringify({env:{BATON_RELAY_URL:value}}));
  configure(url);
  assert.equal(account.settings().origin,'');
  assert.equal(account.setEnabled(true).origin,url);
  await online(account);
  const {pin}=account.settings();
  writeFileSync(file,'{');
  assert.equal(account.settings().registered,true);
  account.setEnabled(false);
  assert.match(account.setEnabled(true).error,/setting.json/);
  assert.equal(account.settings().origin,'');
  assert.equal(account.settings().registered,false);
  configure('invalid');
  assert.match(account.setEnabled(true).error,/BATON_RELAY_URL/);
  configure('');
  assert.equal(account.setEnabled(true).error,null);
  assert.equal(account.settings().origin,'');
  configure(url);
  account.setEnabled(true);
  await online(account);
  assert.equal(account.settings().pin,pin);
  assert.equal(account.settings().error,null);
});

test('Relay switch persists across reopen and invalidates pending invites', async t => {
  const root=mkdtempSync(join(tmpdir(),'baton-relay-switch-'));
  const outer=relayFixture(root), relay=createRelay(outer);
  relay.listen(0,'127.0.0.1');
  await once(relay,'listening');
  const open=()=>accountFixture(join(root,'A'),outer.cert,'Alice','https://127.0.0.1:'+relay.address().port);
  let account=open();
  t.after(async()=>{account.close();await relay.shutdown();rmSync(root,{recursive:true,force:true});});
  await online(account);
  const pending=await account.invite();
  assert.throws(()=>account.setEnabled('false'),/布尔/);
  assert.equal(account.setEnabled(false).online,false);
  assert.equal(account.settings().registered,false);
  await assert.rejects(account.invite(),/尚未连接/);
  account.close();
  const db=new DatabaseSync(join(root,'A','relay-access.sqlite'),{readOnly:true});
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM invitations').get().n,0); }
  finally { db.close(); }
  account=open();
  assert.equal(account.settings().enabled,false);
  assert.equal(account.settings().online,false);
  const replacement=createRelay({protocol:'http'});
  replacement.listen(0,'127.0.0.1');
  await once(replacement,'listening');
  t.after(()=>replacement.shutdown());
  const url='http://127.0.0.1:'+replacement.address().port;
  writeFileSync(join(root,'A','setting.json'),JSON.stringify({env:{BATON_RELAY_URL:url}}));
  assert.equal(account.setEnabled(true).origin,url);
  await online(account);
  assert.notEqual((await account.invite()).link,pending.link);
});
