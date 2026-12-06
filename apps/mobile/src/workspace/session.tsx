// Active workspace session: saved workspaces, the API client for the open one,
// pairing, switching and forgetting. A 401 marks the session expired so the UI
// can ask the user to pair again instead of failing silently.
import { useQueryClient } from '@tanstack/react-query';
import { AppState, Platform } from 'react-native';
import * as Device from 'expo-device';
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import Transport from 'baton-transport';
import {disablePush} from './push';
import { relayInvitation } from './link';
import { type ApiClient, type SessionTokens, hasTokens, closedClient, createApiClient, loginDevice } from '@/api/client';
import { $t } from '@/i18n';

import { type SavedWorkspace, workspaceId, workspaceStore } from './store';

type Session = {
  live: boolean;
  subscribeAttention(listener:(data:string)=>void): () => void;
  ready: boolean;
  active: SavedWorkspace | null;
  client: ApiClient | null;
  expired: boolean;
  login(origin: string, name: string, password: string, pin: string | null): Promise<void>;
  pair(link: string): Promise<void>;
  leave(): Promise<void>;
};

const SessionContext = createContext<Session | null>(null);

/** Device name shown in the Mac's device list. */
function deviceLabel(): string {
  return (Device.deviceName || Device.modelName || (Platform.OS === 'ios' ? 'iPhone' : 'Android')).slice(0, 60);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState<SavedWorkspace | null>(null);
  const [tokens, setTokens] = useState<SessionTokens | null>(null);
  const currentSession = useRef<string | null>(null);
  const pendingSave = useRef<Promise<void>>(Promise.resolve());
  const [expired, setExpired] = useState(false);
  const cache = useQueryClient();
  const busy = useRef(false);
  useEffect(() => {
    (async () => {
      try {
        await workspaceStore.discardLegacy();
        const saved = await workspaceStore.current();
        if (saved && hasTokens(saved.pair)) {
          currentSession.current = saved.pair.refreshToken;
          setActive(saved.workspace); setTokens(saved.pair);
        } else if (saved) {
          if (saved.workspace.deviceKey) await Transport.removeDeviceKey(saved.workspace.deviceKey);
          await workspaceStore.clear();
        }
      } finally { setReady(true); }
    })();
  }, []);
  const login = useCallback(async (origin: string, name: string, password: string, pin: string | null) => {
    if (busy.current || active) throw new Error($t('请先退出当前账号'));
    busy.current = true;
    try {
      const device = deviceLabel();
      const result = await loginDevice(origin, pin, name, password, device);
      const workspace: SavedWorkspace = {id:workspaceId(origin, pin), origin, pin, name:result.workspace,
        mode:result.mode, user:name, device, addedAt:Date.now(), lastUsedAt:Date.now()};
      try { await workspaceStore.save(workspace, result); }
      catch (error) { await createApiClient({origin, pin, ...result}).post('/logout').catch(() => {}); throw error; }
      currentSession.current = result.refreshToken; setTokens(result); setExpired(false); setActive(workspace);
    } finally { busy.current = false; }
  }, [active]);
  const pair = useCallback(async (link: string) => {
    if (active || busy.current) throw Error($t('请先退出当前账号'));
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
      await workspaceStore.save(workspace,result as SessionTokens);
      key=undefined;
      setActive(workspace); currentSession.current = result.refreshToken; setTokens(result as SessionTokens); setExpired(false);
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
  },[active]);
  const client = useMemo(() => active && tokens ? createApiClient({
    ...active, ...tokens,
    onRefresh: pair => {
      const write = pendingSave.current.catch(()=>{}).then(async () => {
        if (currentSession.current === tokens.refreshToken) await workspaceStore.save(active,pair);
      });
      pendingSave.current = write;
      return write;
    },
    onUnauthorized: () => { if (currentSession.current === tokens.refreshToken) setExpired(true); }
  }) : null, [active,tokens]);
  const leave = useCallback(async () => {
    currentSession.current = null;
    if (client) await disablePush(client,true).catch(()=>{});
    await client?.post('/logout').catch(() => {});
    await pendingSave.current.catch(()=>{});
    if (active?.deviceKey) {
      await Transport.removeDeviceKey(active.deviceKey);
      await Transport.clearCache();
    } else if (active) await workspaceStore.remember(active.origin);
    await workspaceStore.clear();
    setActive(null); setTokens(null); setExpired(false);
    cache.removeQueries({ queryKey:['ws'] });
  }, [active, client, cache]);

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
    void renew();
    const subscription = AppState.addEventListener('change',state => {
      if (state === 'active') void renew(); else clearTimeout(timer);
    });
    return () => { stopped=true; clearTimeout(timer); subscription.remove(); };
  },[client,expired]);

  const attentionListeners = useMemo(() => new Set<(data:string)=>void>(), [client]);
  const subscribeAttention = useCallback((listener:(data:string)=>void) => {
    attentionListeners.add(listener);
    return () => { attentionListeners.delete(listener); };
  }, [attentionListeners]);
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!active || !client || expired) return;
    const scope = ['ws', active.id];
    let stop: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let delay = 1000;
    const connect = () => {
      if (disposed || stop || AppState.currentState === 'background') return;
      stop = client.stream('/api/workspace/events', {
        onEvent(type, data) {
          if (disposed) return;
          if (type === 'attention' && AppState.currentState === 'active') {
            attentionListeners.forEach(listener => listener(data));
            return;
          }
          if (type === 'auth-expired') { setExpired(true); return; }
          if (type === 'ready') {
            setLive(true);
            delay = 1000;
            void cache.invalidateQueries({ queryKey: scope }, { cancelRefetch: false });
          } else if (type === 'workspace-change') {
            const topics: string[] = JSON.parse(data);
            void cache.invalidateQueries({
              queryKey: scope,
              predicate: ({ queryKey }) => {
                const key = queryKey[2];
                if (key === 'console') return topics.includes(String(queryKey[3]).startsWith('/api/runs/') ? 'console' : 'chat-console');
                if (['tasks','tasks-archive','task','run','collaboration'].includes(String(key))) return topics.includes('tasks');
                if (['chat','chats'].includes(String(key))) return topics.includes('chats');
                return ['automation','automations','automation-triggers'].includes(String(key)) && (topics.includes('automations') || topics.includes('tasks'));
              },
            }, { cancelRefetch: false });
          }
        },
        onEnd(error) {
          stop = undefined;
          setLive(false);
          if (error?.status === 401) { setExpired(true); return; }
          if (!disposed) { retry = setTimeout(connect, delay); delay = Math.min(15000, delay * 2); }
        },
      });
    };
    const disconnect = () => { clearTimeout(retry); stop?.(); stop = undefined; setLive(false); };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') { disconnect(); delay = 1000; connect(); }
      else if (state === 'background') disconnect();
    });
    connect();
    return () => { disposed = true; subscription.remove(); disconnect(); };
  }, [active?.id, client, expired, cache, attentionListeners]);

  const value = useMemo<Session>(
    () => ({ live, ready, active, client, expired, login, pair, leave, subscribeAttention }),
    [live, ready, active, client, expired, login, pair, leave, subscribeAttention],
  );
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
