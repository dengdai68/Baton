// Public desktop client. Neither the marketplace nor a 401 challenge can override these endpoints.
import { setTimeout as sleep } from 'node:timers/promises';

const clientId = 'Ov23liCmgqbE0yAWDOjH';
export function isGitHubMcp(url) {
  return url.origin === 'https://api.githubcopilot.com' && !url.username && !url.password &&
    /^\/mcp\/?$/.test(url.pathname) && !url.search && !url.hash;
}

export async function githubGrant({show, refreshToken, request=fetch, wait=sleep}) {
  const deadline = Date.now()+95000;
  async function post(path, fields) {
    const remaining = deadline-Date.now();
    if (remaining<=0) throw Error('GitHub 授权超时，请重新读取工具');
    try {
      const response = await request('https://github.com/login/'+path, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(Math.min(15000,remaining)),
        headers:{Accept:'application/json'}, body:new URLSearchParams({client_id:clientId,...fields})
      });
      const data = await response.json();
      if (!response.ok && !data.error) throw Error();
      return data;
    } catch { throw Error('无法连接 GitHub 授权服务，请检查网络后重试'); }
  }
  if (refreshToken) {
    const result = await post('oauth/access_token',{grant_type:'refresh_token',refresh_token:refreshToken});
    if (result.access_token) return result;
    if (!['bad_refresh_token','invalid_grant','expired_token'].includes(result.error)) throw Error('GitHub 刷新授权失败，请重新授权');
  }
  if (!show) throw Error('MCP 需要授权，请在本机重新读取工具');
  const grant = await post('device/code',{scope:'read:user'});
  if (grant.error==='device_flow_disabled') throw Error('GitHub 应用未启用设备码授权');
  if (grant.verification_uri!=='https://github.com/login/device' || !grant.device_code ||
      typeof grant.user_code!=='string' || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(grant.user_code))
    throw Error('GitHub 设备码请求失败，请检查应用配置');
  await show(grant.user_code);
  const expires = Math.min(deadline,Date.now()+grant.expires_in*1000);
  let interval = Math.max(5,grant.interval || 5);
  while (Date.now()+interval*1000<expires) {
    await wait(interval*1000);
    if (Date.now()>=expires) break;
    const result = await post('oauth/access_token',{
      grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:grant.device_code
    });
    if (result.access_token) return result;
    if (result.error==='authorization_pending') continue;
    if (result.error==='slow_down') { interval=Math.max(interval+5,result.interval || 0); continue; }
    if (result.error==='access_denied') throw Error('GitHub 授权已取消');
    if (result.error==='expired_token') break;
    throw Error('GitHub 设备授权失败，请重新读取工具');
  }
  throw Error('GitHub 授权超时，请重新读取工具');
}
