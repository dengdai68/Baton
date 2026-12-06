// Only this module reads signing keys or contacts native push services.
import {createHash, createPrivateKey, createPublicKey, randomUUID, sign} from 'node:crypto';
import {connect as connectH2} from 'node:http2';
import {request as httpsRequest} from 'node:https';
import {request as httpRequest} from 'node:http';
import {chmodSync,mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const production = 'https://api.push.apple.com', sandbox = 'https://api.sandbox.push.apple.com';
const oauth = 'https://oauth2.googleapis.com/token', fcm = 'https://fcm.googleapis.com';
const scope = 'https://www.googleapis.com/auth/firebase.messaging';
const defaultBundle = 'com.dengdai68.baton.mobile';
export const fingerprint = value => createHash('sha256').update(value).digest('hex').slice(0,12);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Validate key material before storing only the fields needed to sign requests. */
function validated(kind, input) {
  try {
    const apns = kind === 'apns';
    const {keyId, teamId, bundleId = defaultBundle, project_id, client_email, private_key} = input;
    if (typeof private_key !== 'string' || private_key.length > 16384 || !/^-----BEGIN (?:EC |RSA )?PRIVATE KEY-----/.test(private_key)) throw Error();
    const key = createPrivateKey(private_key);
    if (apns) {
      if (![keyId,teamId].every(id => typeof id === 'string' && /^[A-Z0-9]{10}$/.test(id))) throw Error();
      if (typeof bundleId !== 'string' || !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(bundleId) || bundleId.length > 255) throw Error();
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') throw Error();
    } else {
      if (typeof project_id !== 'string' || !/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project_id)) throw Error();
      if (typeof client_email !== 'string' || !/^[\w.+-]+@[\w.-]+\.gserviceaccount\.com$/.test(client_email) || client_email.length > 254) throw Error();
      if (key.asymmetricKeyType !== 'rsa') throw Error();
    }
    return {...(apns ? {keyId,teamId,bundleId} : {project_id,client_email}), private_key,
      fingerprint:fingerprint(createPublicKey(key).export({format:'der',type:'spki'})), updatedAt:new Date().toISOString()};
  } catch { throw Error('推送凭据格式无效'); }
}

/** Keep per-provider private files atomic and expose only explicit public metadata. */
export function pushCredentials(root) {
  const dir = join(root,'push');
  // Provider names never become arbitrary file paths.
  function path(kind) {
    if (!['apns','fcm'].includes(kind)) throw Error('未知推送服务');
    return join(dir,kind+'.json');
  }
  // Missing files mean the platform has not been configured.
  function read(kind) {
    try { return JSON.parse(readFileSync(path(kind),'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw Error('无法读取推送凭据'); }
  }
  // Public responses are built from an allowlist.
  function metadata(kind) {
    const value = read(kind);
    if (!value) return {configured:false};
    const names = kind === 'apns' ? ['keyId','teamId','bundleId'] : ['project_id','client_email'];
    return {configured:true,...Object.fromEntries([...names,'fingerprint','updatedAt'].map(k => [k,value[k]]))};
  }
  return {read,metadata,remove(kind) { rmSync(path(kind),{force:true}); return metadata(kind); },
    save(kind,input) {
      const dest = path(kind), value = validated(kind,input);
      mkdirSync(dir,{recursive:true,mode:0o700}); chmodSync(dir,0o700);
      const tmp = join(dir,randomUUID());
      try { writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'}); renameSync(tmp,dest); }
      finally { rmSync(tmp,{force:true}); }
      return metadata(kind);
    }};
}

/** Build compact JWTs, using JOSE's fixed-width signature encoding for ES256. */
function jwt(key, header, claims) {
  const content = encode(header)+'.'+encode(claims);
  const signature = sign('sha256',Buffer.from(content),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
  return content+'.'+signature;
}

/** Collect bounded provider replies without surfacing response text to logs or clients. */
async function response(stream,status) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 65536) throw Error('push_response_limit');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = {}; }
  return {status,body};
}

/** POST directly to FCM/OAuth. Plain HTTP is used only by injected loopback fixtures. */
function post(url,headers,body) {
  const request = new URL(url).protocol === 'http:' ? httpRequest : httpsRequest;
  return new Promise((resolve,reject) => {
    const req = request(url,{method:'POST',headers,signal:AbortSignal.timeout(15000)},res => resolve(response(res,res.statusCode)));
    req.on('error',reject);
    req.end(body);
  });
}

/** Send one APNs request with a bounded HTTP/2 stream and session lifetime. */
async function applePost(origin,headers,body) {
  const session = connectH2(origin);
  const timer = setTimeout(() => session.destroy(Error('push_timeout')),15000);
  try {
    return await new Promise((resolve,reject) => {
      session.on('error',reject);
      const req = session.request(headers);
      req.on('error',reject);
      req.once('response',fields => resolve(response(req,Number(fields[':status']))));
      req.once('close',() => reject(Error('push_stream_closed')));
      req.end(JSON.stringify(body));
    });
  } finally { clearTimeout(timer); session.destroy(); }
}
const outcome = status => status >= 200 && status < 300 ? 'sent' : status === 429 || status >= 500 ? 'retry' : 'rejected';

/** Cache provider authorizations independently; transport results contain no credentials or raw provider errors. */
export function createPushTransport({productionUrl=production,sandboxUrl=sandbox,oauthUrl=oauth,fcmUrl=fcm,now=Date.now} = {}) {
  let apple, google;
  // Probe the alternate environment only after an explicit token mismatch.
  async function apns(key,device,message,valid) {
    const iat = Math.floor(now()/1000), identity = [key.keyId,key.teamId,key.fingerprint].join('/');
    if (apple?.identity !== identity || iat - apple.iat >= 3000) {
      apple = {identity,iat,token:jwt(key.private_key,{alg:'ES256',kid:key.keyId},{iss:key.teamId,iat})};
    }
    const group = message.data.taskId || message.data.conversationId || 'test';
    for (const env of device.environment === 'sandbox' ? ['sandbox','production'] : ['production','sandbox']) {
      if (!valid()) return {result:'cancelled'};
      // Expo on iOS exposes the custom body dictionary as notification.request.content.data.
      const packet = {aps:{alert:message.alert,sound:'default','thread-id':group},body:message.data};
      const {status,body} = await applePost(env === 'sandbox' ? sandboxUrl : productionUrl,{
        ':method':'POST', ':path':'/3/device/'+device.token, authorization:'bearer '+apple.token,
        'apns-topic':key.bundleId, 'apns-priority':'10','apns-push-type':'alert','apns-expiration':String(iat+86400),
        'apns-collapse-id':createHash('sha256').update(group+'/'+message.data.type).digest('hex')
      },packet);
      if (status === 410 && body.reason === 'Unregistered') return {result:'invalid'};
      if (status === 400 && body.reason === 'BadDeviceToken') continue;
      return {result:outcome(status),...(status === 200 ? {environment:env} : {})};
    }
    return {result:'invalid'};
  }
  // Concurrent deliveries share one OAuth exchange.
  async function access(key) {
    const identity = key.client_email+'/'+key.fingerprint;
    if (google?.identity === identity && (google.pending || google.expires > now()+300000)) return google.pending || google;
    const entry = {identity}, iat = Math.floor(now()/1000);
    google = entry;
    entry.pending = (async () => {
      const assertion = jwt(key.private_key,{alg:'RS256',typ:'JWT'},{iss:key.client_email,scope,aud:oauthUrl,iat,exp:iat+3600});
      const form = new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion});
      const {status,body} = await post(oauthUrl,{'content-type':'application/x-www-form-urlencoded'},form.toString());
      if (status !== 200 || typeof body.access_token !== 'string') return {result:status === 200 ? 'rejected' : outcome(status)};
      Object.assign(entry,{token:body.access_token,expires:now()+Number(body.expires_in)*1000});
      return entry;
    })();
    try { return await entry.pending; } finally { delete entry.pending; }
  }
  return async function send(key,device,message,valid=()=>true) {
    if (!key) return {result:'unconfigured'};
    if (device.platform === 'ios') return apns(key,device,message,valid);
    const grant = await access(key);
    if (!grant.token) return {result:grant.result};
    if (!valid()) return {result:'cancelled'};
    const {status,body} = await post(fcmUrl+'/v1/projects/'+key.project_id+'/messages:send',{
      authorization:'Bearer '+grant.token,'content-type':'application/json'
    },JSON.stringify({message:{token:device.token,notification:message.alert,data:message.data,android:{priority:'HIGH',notification:{channel_id:'attention'}}}}));
    const errors = body.error?.details || [];
    const fcmCode = errors.find(d => d['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError')?.errorCode;
    const badToken = errors.some(d => d.fieldViolations?.some(v => v.field === 'message.token'));
    if (fcmCode === 'UNREGISTERED' || (body.error?.status === 'INVALID_ARGUMENT' && (badToken || /registration token.*not a valid/i.test(body.error?.message)))) return {result:'invalid'};
    return {result:outcome(status)};
  };
}
