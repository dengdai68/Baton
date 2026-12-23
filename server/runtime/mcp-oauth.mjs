// Credentials live next to, never inside, the immutable installation configuration.
import { githubGrant, isGitHubMcp } from './mcp-github.mjs';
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

// The browser can leave as soon as the code arrives. Token exchange happens afterwards.
async function callbackPage(deviceCode) {
  const asset = path => readFile(new URL(path, import.meta.url));
  const [template, tokens, mark] = await Promise.all([
    asset('./mcp-callback.html'), asset('../../web/tokens.css'), asset('../../web/icons/trayTemplate@2x.png')
  ]);
  const page = template.toString().replace('/* tokens */', () => tokens.toString())
    .replace('{{mark}}', mark.toString('base64'));
  if (deviceCode) {
    // githubGrant validates the user-facing code. Never render the private device_code.
    return () => page.replaceAll('{{title}}','连接 GitHub')
      .replace('{{status}}','device').replace('{{message}}','复制设备码，再到 GitHub 输入。')
      .replace('{{action}}','<code>'+deviceCode+'</code><a href="https://github.com/login/device" rel="noreferrer">前往 GitHub 授权 ↗</a>')
      .replace('{{footer}}','仅限本人使用，请勿分享设备码。');
  }
  return received => page.replace('{{action}}','').replace('{{footer}}','现在可以关闭此标签页').replaceAll('{{title}}', received ? '已收到授权' : '授权已取消')
    .replace('{{message}}', received ? '请返回 Baton 查看连接结果。' : '如需重新授权，请返回 Baton 重试。')
    .replace('{{status}}', received ? 'received' : 'cancelled');
}

async function callback(deviceCode) {
  const render = await callbackPage(deviceCode);
  const state = randomBytes(32).toString('hex');
  const result = Promise.withResolvers();
  const server = createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); }
    catch { res.writeHead(400).end(); return; }
    res.setHeader('Cache-Control','no-store');
    const valid = deviceCode ? url.pathname === '/device/'+state :
      url.pathname === '/callback' && url.searchParams.get('state') === state;
    if (req.method !== 'GET' || req.headers.host !== host || !valid) {
      res.writeHead(400).end('Invalid callback'); return;
    }
    const code = url.searchParams.get('code');
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('Referrer-Policy','no-referrer');
    res.end(render(Boolean(code)));
    result.resolve(code);
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const host = '127.0.0.1:' + server.address().port;
  if (deviceCode) return {
    url:new URL('http://'+host+'/device/'+state),
    close(){ server.close(); server.closeAllConnections(); }
  };
  const timer = setTimeout(() => result.resolve(null), 90000);
  return {state, url:'http://' + host + '/callback', code:result.promise,
    close(){ clearTimeout(timer); server.close(); server.closeAllConnections(); }};
}

const openBrowser = url => promisify(execFile)(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url.href]);
const required = 'MCP 需要授权，请在本机重新读取工具';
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
    async function saveTokens(tokens,client,redirectUrl) {
      if (!tokens.access_token) throw Error(required);
      const expires = tokens.expires_in ? Date.now()+tokens.expires_in*1000 : null;
      await handle.writeFile(JSON.stringify({tokens,client,redirectUrl,expires}));
      await rename(tmp,file(path));
    }
    if (isGitHubMcp(endpoint)) {
      let page;
      try {
        const show = interactive ? async code => {
          page = await callback(code);
          try { await open(page.url); } catch { throw Error('无法打开 GitHub 授权页'); }
        } : undefined;
        const tokens = await githubGrant({show,refreshToken:current.tokens?.refresh_token});
        await saveTokens(tokens);
        return tokens;
      } finally { page?.close(); }
    }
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
      saveTokens:tokens=>saveTokens(tokens,client,redirectUrl)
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
    const challenge = response.headers.get('www-authenticate');
    // Some MCP servers omit the challenge. Let the SDK discover OAuth metadata
    // on a bare 401, but never override an explicit non-Bearer scheme.
    if (response.status !== 401 || (challenge && !/^Bearer\b/i.test(challenge))) return response;
    await response.body?.cancel();
    pending ||= authorize(response,token).finally(()=>{pending=undefined;});
    const tokens = await pending;
    if(!tokens)throw Error(required);
    const retry = await request(tokens.access_token);
    if (retry.status === 401) { await retry.body?.cancel(); throw Error(required); }
    return retry;
  };
}
