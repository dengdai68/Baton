// Active workspace session: saved workspaces, the API client for the open one,
// pairing, switching and forgetting. A 401 marks the session expired so the UI
// can ask the user to pair again instead of failing silently.
import { useQueryClient } from '@tanstack/react-query';

import { AppState, Platform } from 'react-native';
import * as Device from 'expo-device';
import { createContext, type ReactNode, use, useCallback, useEffect, useRef, useState } from 'react';

import Transport from 'baton-transport';
import {disablePush,pushAvailable} from './push';
import { relayInvitation } from './link';
import { type ApiClient, type SessionTokens, hasTokens, closedClient, createApiClient, loginDevice } from '@/api/client';
import { $t } from '@/i18n';

import { type Login, type SavedWorkspace, workspaceId, workspaceStore } from './store';

import { retryDelay, retryRead, streamReach, transient, workspaceRefresh } from './recovery';

export type Reach = 'connecting'| 'unknown'|'online'|'offline'|'expired'|'certificate';
type Entry = {login:Login; client:ApiClient; reach:Reach; checkedAt?:number; pending?:Promise<string>};
type Session = {
  live: boolean;
  ready: boolean;
  loadError:string;
  retryLoad():void;
  active: SavedWorkspace | null;
  client: ApiClient | null;
  expired: boolean;
  login(origin: string, name: string, password: string, pin: string | null, expected?:string): Promise<void>;
  pair(link: string,expected?:string): Promise<void>;
  leave(id?:string,forgetAddress?:boolean): Promise<void>;
  workspaces: SavedWorkspace[];
  reach(id:string):Reach;
  probe(id:string):Promise<string>;
  switchTo(id:string):Promise<string>;
};

const SessionContext = createContext<Session | null>(null);

/** Device name shown in the Mac's device list. */
function deviceLabel(): string {
  return (Device.deviceName || Device.modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Android')).slice(0, 60);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const entries = useRef(new Map<string,Entry>()).current;
  const [activeId,setActiveId] = useState<string|null>(null);
  const selected = useRef<string|null>(null);
  const [,revision] = useState(0);
  const publish = useCallback(()=>revision(n=>n+1),[]);
  const cache = useQueryClient();
  const busy = useRef(false);
  const writeQueue = useRef(Promise.resolve());
  const enqueue = useCallback((work:()=>Promise<void>)=>{
    const next = writeQueue.current.then(work);
    writeQueue.current = next.catch(()=>{});
    return next;
  },[]);
  const build = useCallback((login:Login):Entry => {
    const id = login.workspace.id;
    const entry:Entry = {login,reach:'unknown',client:createApiClient({
      ...login.workspace,...login.pair,
      onRefresh:pair=>enqueue(async()=>{
        entry.login = {...entry.login,pair};
        if (entries.get(id) === entry) await workspaceStore.write(entry.login);
      }),
      onUnauthorized:()=>{entry.reach='expired';publish();},
    })};
    return entry;
  },[entries,enqueue,publish]);
  const [loadError,setLoadError] = useState('');
  const [loadAttempt,retryLoad]=useState(0);
  useEffect(()=>{
    workspaceStore.load().then(({entries:saved,active})=>{
      for (const login of saved) entries.set(login.workspace.id,build(login));
      selected.current=active;setActiveId(active);setReady(true);
    }).catch(error=>setLoadError(error.message));
  },[entries,build,loadAttempt]);
  const probeEntry = useCallback((entry:Entry):Promise<string>=>{
    if (entry.pending) return entry.pending;
    const saved = entries.get(entry.login.workspace.id)===entry;
    entry.pending = (async()=>{
      try {
        for (let attempt=0; ; attempt++) {
          try {
            return await verify();
          } catch (error) {
            if (!retryRead(attempt,error)) throw error;
            if (entry.reach!=='expired' && entry.reach!=='certificate') entry.reach='connecting';
            publish();
            await new Promise(resolve=>setTimeout(resolve,retryDelay(attempt)));
            if (saved && entries.get(entry.login.workspace.id)!==entry) throw error;
          }
        }
      } catch(error) {
        entry.checkedAt=Date.now();
        const e=error as {status?:number;code?:string};
        if (entry.reach!=='expired' && entry.reach!=='certificate')
          entry.reach=e.status===401?'expired':e.code==='PIN_MISMATCH'?'certificate':'offline';
        throw error;
      } finally {entry.pending=undefined;publish();}
      async function verify() {
        const {installationId} = await entry.client.get<{installationId:string}>('/api/bootstrap?view=shell');
        if (!installationId || (entry.login.workspace.installationId && entry.login.workspace.installationId !== installationId))
          throw Error($t('工作空间身份不匹配'));
        const details = await entry.client.get<{name:string}>('/api/settings/current-workspace');
        const name = details.name?.trim() || entry.login.workspace.name;
        if (!entry.login.workspace.installationId || entry.login.workspace.name !== name) {
          await enqueue(async()=>{
            const updated = {...entry.login,workspace:{...entry.login.workspace,installationId,name}};
            if (entries.get(updated.workspace.id) === entry) await workspaceStore.write(updated);
            entry.login = updated;
          });
        }
        entry.checkedAt=Date.now();
        if (entry.reach!=='expired') entry.reach='online';
        return installationId;
      }
    })();
    return entry.pending;
  },[enqueue,entries,publish]);
  const requireEntry=useCallback((id:string)=>{
    const entry=entries.get(id);
    if(!entry) throw Error($t('工作空间已移除'));
    return entry;
  },[entries]);
  const probe=useCallback((id:string)=>probeEntry(requireEntry(id)),[probeEntry,requireEntry]);
  const select=(id:string|null)=>{
    selected.current=id;setActiveId(id);publish();
  };
  const stopPush=(next:string|null)=>{
    const old=selected.current && entries.get(selected.current);
    if(pushAvailable && old && selected.current!==next) void disablePush(old.client,true).catch(()=>{});
  };
  const switchTo=async(id:string)=>{
    if(busy.current) throw Error($t('正在切换工作空间'));
    busy.current=true;
    try {
      const installation=await probe(id);
      await workspaceStore.select([...entries.keys()],id);
      stopPush(id);select(id);return installation;
    } finally {busy.current=false;}
  };
  const install=async(workspace:SavedWorkspace,pair:SessionTokens,expected?:string)=>{
    workspace.id=workspace.id+'.'+Date.now().toString(36);
    const entry=build({workspace,pair:{token:pair.token,refreshToken:pair.refreshToken,refreshAt:pair.refreshAt,expiresAt:pair.expiresAt}});
    const identity=await probeEntry(entry);
    const target=expected ? requireEntry(expected).login.workspace : undefined;
    if(target && (target.user!==workspace.user || (!!target.relay)!==(!!workspace.relay) ||
        (target.installationId ? target.installationId!==identity : target.relay ? target.pin!==workspace.pin : target.origin!==workspace.origin)))
      throw Error($t('工作空间身份不匹配'));
    const old=(expected && entries.get(expected)) || [...entries.values()].find(({login:{workspace:w}})=>w.user===workspace.user &&
      (workspace.relay ? !!w.relay && (w.installationId ? w.installationId===identity : w.relay===workspace.relay && w.pin===workspace.pin) : !w.relay && w.origin===workspace.origin));

    await enqueue(async()=>{
      await workspaceStore.write(entry.login);
      const ids=[...entries.keys()].filter(id=>id!==old?.login.workspace.id);
      try {await workspaceStore.select([...ids,workspace.id],workspace.id);}
      catch(error){await workspaceStore.remove(workspace.id);throw error;}
      stopPush(workspace.id);
      if(old) entries.delete(old.login.workspace.id);
      entries.set(workspace.id,entry);
      select(workspace.id);
    });
    if(old) {
      await enqueue(()=>workspaceStore.remove(old.login.workspace.id)).catch(()=>{});
      cache.removeQueries({queryKey:['ws',old.login.workspace.id]});
      await old.client.post('/logout').catch(()=>{});
      if(old.login.workspace.deviceKey) await Transport.removeDeviceKey(old.login.workspace.deviceKey).catch(()=>{});
    }
  };
  const activeEntry=activeId ? entries.get(activeId) : undefined;
  const active=activeEntry?.login.workspace ?? null;
  const client=activeEntry?.client ?? null;
  const expired=activeEntry?.reach==='expired';
  const login = async (origin: string, name: string, password: string, pin: string | null, expected?:string) => {
    if (busy.current) throw Error($t('正在切换工作空间'));
    busy.current = true;
    try {
      const device = deviceLabel();
      const result = await loginDevice(origin, pin, name, password, device);
      const workspace: SavedWorkspace = {id:workspaceId(origin, pin), origin, pin, name:result.workspace,
        mode:result.mode, user:name, device, addedAt:Date.now(), lastUsedAt:Date.now()};
      try { await install(workspace, result,expected); }
      catch (error) { await createApiClient({origin, pin, ...result}).post('/logout').catch(() => {}); throw error; }

    } finally { busy.current = false; }
  };
  const pair = async (link: string,expected?:string) => {
    if (busy.current) throw Error($t('正在切换工作空间'));
    let invite: ReturnType<typeof relayInvitation>;
    try { invite = relayInvitation(link); } catch { throw Error($t('配对地址无效')); }
    busy.current = true;
    let key: string | undefined;
    try {
      key = await Transport.newDeviceKey();
      const device = deviceLabel();
      // Report our own address: a Relay behind Docker NAT only sees its gateway.
      // Optional: a build without this native method (or with no network) still pairs.
      const address = await Promise.resolve().then(() => Transport.localAddress()).catch(() => null);
      const response = await Transport.request({relay:invite.relay,deviceKey:key,pin:invite.pin,
        url:'https://'+invite.route+'.baton.invalid/relay/redeem',method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({t:invite.token,device,...(address ? {address} : {})}),timeout:20});
      let result: SessionTokens & {channel?:string;workspace?:string;mode?:'local';user?:string;error?:string};
      try { result = JSON.parse(response.body || '{}'); } catch { throw Error($t('配对响应无法识别，请重试。')); }
      // Surface the real outcome instead of one generic message: 410 is an expired/used
      // invite (regenerate on the Mac); anything else keeps the Mac's own reason.
      if (response.status === 410) throw Error($t('配对二维码已过期或已使用，请在 Mac 上重新生成后再扫。'));
      if (response.status !== 200 || !/^[0-9a-f]{32}$/.test(result.channel || '') || !hasTokens(result))
        throw Error(result.error ? $t(result.error) : $t('配对失败（{0}），请在 Mac 上重新生成配对二维码。', [String(response.status)]));
      const origin = 'https://'+result.channel+'.baton.invalid';
      const workspace: SavedWorkspace = {id:'relay.'+result.channel,origin,pin:invite.pin,relay:invite.relay,deviceKey:key,
        name:result.workspace!,mode:result.mode!,user:result.user!,device,addedAt:Date.now(),lastUsedAt:Date.now()};
      try { await install(workspace,result,expected); }
      catch(error){await createApiClient({...workspace,...result}).post('/logout').catch(()=>{});throw error;}
      key=undefined;
    } catch (error) {
      // Keep the specific reasons above; only genuine transport failures get the
      // connection hint, and it names the underlying error so it is diagnosable.
      const message = (error as Error).message;
      if (/配对|请重新配对|已过期|已使用/.test(message)) throw error;
      throw Error($t('无法连接 Mac 配对服务：{0}', [message || $t('未知错误')]));
    } finally {
      busy.current = false;
      if (key) await Transport.removeDeviceKey(key).catch(()=>{});
    }
  };
  const leave=async(id=selected.current ?? '',forgetAddress=false)=>{
    if(busy.current) throw Error($t('正在切换工作空间'));
    busy.current=true;
    try {
      const entry=requireEntry(id);
      const remaining=[...entries.keys()].filter(key=>key!==id);
      const next=selected.current===id ? null : selected.current;
      await workspaceStore.select(remaining,next);
      stopPush(next);entries.delete(id);select(next);
      await enqueue(()=>workspaceStore.remove(id));
      await entry.client.post('/logout').catch(()=>{});
      const w=entry.login.workspace;
      if(w.deviceKey) await Transport.removeDeviceKey(w.deviceKey);
      else if(!forgetAddress) await workspaceStore.remember(w.origin);
      else if(![...entries.values()].some(e=>e.login.workspace.origin===w.origin)) await workspaceStore.forget(w.origin);
      cache.removeQueries({queryKey:['ws',id]});
    } finally {busy.current=false;}
  };
  useEffect(() => {
    if (!client || expired) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function renew() {
      clearTimeout(timer);
      if (AppState.currentState === 'background') return;
      try { await client!.authorize(); } catch { /* Retry when connectivity returns. */ }
      if (!stopped) timer = setTimeout(renew,Math.max(30000,client!.nextRefresh()-Date.now()));
    }
    if(activeId) void probe(activeId).catch(()=>{});
    void renew();
    const subscription = AppState.addEventListener('change',state => {
      if (state === 'active') { if(activeId) void probe(activeId).catch(()=>{}); void renew(); } else clearTimeout(timer);
    });
    return () => { stopped=true; clearTimeout(timer); subscription.remove(); };
  },[client,expired]);

  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!active || !client || expired) return;
    const sync = workspaceRefresh(cache, active.id);
    let stop: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let attempt = 0;
    const connect = () => {
      if (disposed || stop || AppState.currentState === 'background') return;
      stop = client.stream('/api/workspace/events', {
        onEvent(type, data) {
          if (disposed) return;
          if (type === 'auth-expired') { if(activeEntry) activeEntry.reach='expired';publish(); return; }
          if (type === 'ready') {
            if(activeEntry) activeEntry.reach='online';publish();setLive(true);
            attempt = 0;
            sync.refresh();
          } else if (type === 'workspace-change') {
            const topics: string[] = JSON.parse(data);
            sync.refresh(({ queryKey }) => {
                const key = queryKey[2];
                if (key === 'console') return topics.includes(String(queryKey[3]).startsWith('/api/runs/') ? 'console' : 'chat-console');
                if (['tasks','tasks-archive','task','run','collaboration'].includes(String(key))) return topics.includes('tasks');
                if (['chat','chats'].includes(String(key))) return topics.includes('chats');
                return ['automation','automations','automation-triggers'].includes(String(key)) && (topics.includes('automations') || topics.includes('tasks'));
            });
          }
        },
        onEnd(error) {
          if(disposed) return;
          if(activeEntry && activeEntry.reach!=='expired') {
            activeEntry.reach=error?.code==='PIN_MISMATCH'?'certificate':streamReach(attempt);
            activeEntry.checkedAt=Date.now();publish();
          }
          stop = undefined;
          setLive(false);
          if (error?.status === 401) { if(activeEntry) activeEntry.reach='expired';publish(); return; }
          if (error?.code==='PIN_MISMATCH' || activeEntry?.reach==='expired') return;
          retry = setTimeout(connect, retryDelay(attempt++));
        },
      });
    };
    const disconnect = () => { clearTimeout(retry); stop?.(); stop = undefined; setLive(false); };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') { disconnect(); attempt = 0; sync.refresh(); connect(); }
      else if (state === 'background') disconnect();
    });
    connect();
    return () => { disposed = true; sync.dispose(); subscription.remove(); disconnect(); };
  }, [active?.id, client, expired, cache]);

  const [readReach, setReadReach] = useState<{id:string; state:Reach}>();
  useEffect(() => {
    setReadReach(undefined);
    if (!activeId) return;
    const failures = new Map<string, 'connecting'|'offline'>();
    return cache.getQueryCache().subscribe(event => {
      const {query} = event;
      if (query.queryKey[0]!=='ws' || query.queryKey[1]!==activeId) return;
      const key=query.queryHash;
      if (event.type==='updated' && event.action.type==='failed' && transient(event.action.error))
        failures.set(key,'connecting');
      else if (event.type==='updated' && event.action.type==='error' && transient(event.action.error) && failures.has(key))
        failures.set(key,'offline');
      else if (event.type==='removed' || (event.type==='observerRemoved' && !query.isActive()) ||
          (event.type==='updated' && (event.action.type==='success' || event.action.type==='error'))) {
        if (!failures.delete(key)) return;
      } else return;
      const state = [...failures.values()].includes('connecting') ? 'connecting' : 'offline';
      setReadReach(failures.size ? {id:activeId,state} : undefined);
    });
  },[cache,activeId]);

  const value:Session={live,ready:ready || !!loadError,loadError,retryLoad:()=>{setLoadError('');retryLoad(n=>n+1);},active,client,expired,login,pair,leave,probe,switchTo,
    workspaces:[...entries.values()].map(entry=>entry.login.workspace),reach:id=>{
      const entry=entries.get(id);
      if(!entry)return 'unknown';
      if(id===activeId && readReach?.id===id && (entry.reach==='online'||entry.reach==='unknown'))return readReach.state;
      if(id!==activeId && (entry.reach==='online'||entry.reach==='offline') && Date.now()-(entry.checkedAt??0)>60000)return 'unknown';
      return entry.reach;
    }};
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('SessionProvider missing');
  return session;
}

const closed = closedClient();

/** The API client of the open workspace; after it closes, calls reject instead of crashing screens that are still unmounting. */
export function useClient(): ApiClient {
  const { client } = useSession();
  return client ?? closed;
}
