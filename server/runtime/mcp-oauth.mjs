// Credentials live next to, never inside, the immutable installation configuration.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, rename, rm, open as openFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { auth, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';

const file = path => join(dirname(path), 'oauth.json');
const loopback = url => ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
export function supportsOAuth(service) {
  if (!service.url || Object.keys(service.headers || {}).some(k => k.toLowerCase() === 'authorization')) return false;
  const url = new URL(service.url);
  return url.protocol === 'https:' || loopback(url);
}
async function load(path) {
  try { return JSON.parse(await readFile(file(path), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
export async function oauthStatus(path) {
  const data = await load(path);
  return data.tokens ? (data.expires && Date.now() >= data.expires ? 'expired' : 'authorized') : 'disconnected';
}
export async function forgetOAuth(path) {
  // Unlink any in-flight grant before removing credentials. Its open descriptor
  // can still be written, but can no longer be renamed into the live file.
  for (const name of await readdir(dirname(path))) {
    if (/^oauth\.json\.[a-f0-9-]{36}$/.test(name)) await rm(join(dirname(path),name),{force:true});
  }
  await rm(file(path),{force:true});
}
export async function oauthSecrets(path) {
  const {tokens,client}=await load(path);
  return [tokens?.access_token,tokens?.refresh_token,client?.client_secret].filter(Boolean);
}

async function callback() {
  const state = randomBytes(32).toString('hex');
  const result = Promise.withResolvers();
  const server = createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); }
    catch { res.writeHead(400).end(); return; }
    res.setHeader('Cache-Control','no-store');
    if (req.method !== 'GET' || req.headers.host !== host || url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
      res.writeHead(400).end('Invalid callback'); return;
    }
    const code = url.searchParams.get('code');
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.end(code ? '已收到授权响应，请返回 Baton 查看连接结果。' : '授权已取消，请返回 Baton。');
    result.resolve(code);
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const host = '127.0.0.1:' + server.address().port;
  const timer = setTimeout(() => result.resolve(null), 90000);
  return {state, url:'http://' + host + '/callback', code:result.promise,
    close(){ clearTimeout(timer); server.close(); server.closeAllConnections(); }};
}

const openBrowser = url => promisify(execFile)(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url.href]);
const required = 'MCP 需要授权，请在 MCP 详情中授权';
export function oauthFetch(path, endpoint, send, {interactive=false, open=openBrowser}={}) {
  let pending;
  async function authorize(response, previous) {
    const tmp=file(path)+'.'+randomUUID();
    const handle=await openFile(tmp,'wx',0o600);
    try { return await grant(response,previous,tmp,handle); }
    finally { await handle.close(); await rm(tmp,{force:true}); }
  }
  async function grant(response, previous, tmp, handle, fresh=false) {
    const current = await load(path);
    if (current.tokens && current.tokens.access_token !== previous) return current.tokens;
    if (!interactive && !current.tokens?.refresh_token) throw Error(required);
    const {resourceMetadataUrl,scope} = extractWWWAuthenticateParams(response);
    const local = loopback(endpoint);
    function check(url) {
      if (url.username || url.password || (url.protocol !== 'https:' && !(local && loopback(url) && url.protocol === 'http:'))
          || (!local && loopback(url))) throw Error('不安全的授权地址');
    }
    if (resourceMetadataUrl && resourceMetadataUrl.origin !== endpoint.origin) throw Error('MCP 授权资源地址来源不匹配');
    if(fresh)current.tokens=undefined;
    const cb = interactive && !current.tokens?.refresh_token ? await callback() : null;
    let verifier, discovery, cancelled = false;
    const redirectUrl = cb?.url || current.redirectUrl;
    // New interactive sessions register the exact ephemeral loopback URI.
    let client = cb ? undefined : current.client;
    const provider = {
      redirectUrl, state:()=>cb?.state,
      clientMetadata:{client_name:'Baton',redirect_uris:[redirectUrl],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'},
      clientInformation:()=>client, saveClientInformation:value=>{client=value;},
      tokens:()=>current.tokens,
      invalidateCredentials(scope){
        if(scope === 'all' || scope === 'client') client=undefined;
        if(scope === 'all' || scope === 'tokens') current.tokens=undefined;
      },
      saveCodeVerifier:value=>{verifier=value;}, codeVerifier:()=>verifier,
      discoveryState:()=>discovery, saveDiscoveryState:value=>{discovery=value;},
      async redirectToAuthorization(url) {
        if (!cb) throw Error(required);
        check(url);
        await open(url);
      },
      async saveTokens(tokens) {
        if (!tokens.access_token) throw Error(required);

        const expires = tokens.expires_in ? Date.now()+tokens.expires_in*1000 : null;
        await handle.writeFile(JSON.stringify({tokens,client,redirectUrl,expires}));
        await rename(tmp,file(path));
      }
    };
    const options = {serverUrl:endpoint,resourceMetadataUrl,scope,fetchFn:(input,init)=>{
      const url=new URL(input instanceof Request ? input.url : input);
      check(url);
      return fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(15000)});
    }};
    try {
      if (await auth(provider,options) === 'REDIRECT') {
        const code = await cb.code;
        if (!code) { cancelled=true; throw Error(); }
        if (await auth(provider,{...options,authorizationCode:code}) !== 'AUTHORIZED') throw Error();
      }
      return (await load(path)).tokens;
    } catch (error) {
      if (interactive && !cb && error.message===required) {
        return grant(response,previous,tmp,handle,true);
      }
      throw Error(!interactive ? required : cancelled ? 'MCP 授权已取消或超时' : 'MCP 授权失败，请检查网络和服务的 OAuth 客户端注册支持');
    } finally { cb?.close(); }
  }
  return async (input,init={}) => {
    const request = token => {
      const headers = new Headers(init.headers);
      if (token) headers.set('Authorization','Bearer '+token);
      return send(input,{...init,headers});
    };
    const target=new URL(input instanceof Request ? input.url : input);
    if(target.origin!==endpoint.origin)throw Error('MCP 拒绝跨来源请求');
    const token = (await load(path)).tokens?.access_token;
    const response = await request(token);
    if (response.status !== 401 || !/^Bearer\b/i.test(response.headers.get('www-authenticate') || '')) return response;
    await response.body?.cancel();
    pending ||= authorize(response,token).finally(()=>{pending=undefined;});
    const tokens = await pending;
    if(!tokens)throw Error(required);
    const retry = await request(tokens.access_token);
    if (retry.status === 401) { await retry.body?.cancel(); throw Error(required); }
    return retry;
  };
}
