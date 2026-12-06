import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import {Platform} from 'react-native';
import {useEffect,useSyncExternalStore} from 'react';
import type {ApiClient} from '@/api/client';
import {$t} from '@/i18n';

const config = Constants.expoConfig?.extra;
export const pushAvailable = (Platform.OS === 'ios' && config?.iosPush === true)
  || (Platform.OS === 'android' && config?.androidPush === true);
const endpoint = '/api/devices/current/push';
const preference = 'baton.push.session';
// Serialize token rotation against disable/logout, including native callbacks delivered during enrollment.
let pending:Promise<unknown> = Promise.resolve();
function serial<T>(work:()=>Promise<T>):Promise<T> {
  const next = pending.then(work,work);
  pending = next.catch(()=>{});
  return next;
}
export const enrolled = async (session:string) => (await SecureStore.getItemAsync(preference)) === session;

// This phone's choice applies to both the workspace stream and native pushes.
const enabledKey = 'baton.notifications.enabled';
let enabled:boolean | null = null;
let loading:Promise<boolean> | undefined;
const listeners = new Set<()=>void>();
function publish(value:boolean) {
  enabled = value;
  listeners.forEach(listener=>listener());
}
export function notificationsAllowed():Promise<boolean> {
  if (enabled !== null) return Promise.resolve(enabled);
  return loading ??= SecureStore.getItemAsync(enabledKey).then(value=>{
    if (enabled === null) publish(value !== 'off');
    return enabled!;
  }).finally(()=>{loading=undefined;});
}
const subscribe = (listener:()=>void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function useNotificationsAllowed() {
  const value = useSyncExternalStore(subscribe,()=>enabled);
  useEffect(()=>{void notificationsAllowed().catch(()=>{});},[]);
  return value;
}
export function setNotificationsAllowed(client:ApiClient,value:boolean) {
  return serial(async ()=>{
    if (!value && (pushAvailable || await SecureStore.getItemAsync(preference))) {
      await client.del(endpoint,{});
      await SecureStore.deleteItemAsync(preference);
    }
    await SecureStore.setItemAsync(enabledKey,value ? 'on' : 'off');
    publish(value);
  });
}

/** Ensure Android creates its alert channel before the first permission prompt. */
export async function channel() {
  if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('attention',{
    name:$t('关注事项'),importance:Notifications.AndroidImportance.HIGH,sound:'default'
  });
}

/** Return the native Apple/Firebase token. The backend registers it for this authenticated session. */
async function nativeToken() {
  let timeout:ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Notifications.getDevicePushTokenAsync(),new Promise<never>((_,reject)=>{
      timeout=setTimeout(()=>reject(Error('timeout')),20000);
    })]);
  } catch (error) {
    if (/aps-environment|entitlement|Default FirebaseApp|google-services|unavailable on/i.test(String(error))) throw Error($t('此安装包未配置推送'));
    throw Error($t('无法取得设备推送令牌，请检查网络后重试'));
  } finally { clearTimeout(timeout); }
}
/** Reconcile device registration when the app resumes or the native token rotates. */
export function refreshPush(client:ApiClient,session:string,changed?:Notifications.DevicePushToken) {
  return serial(async () => {
    if (!pushAvailable || !await notificationsAllowed()) return;
    if (!await enrolled(session) && await SecureStore.getItemAsync(enabledKey) !== 'on') return;
    if (!(await Notifications.getPermissionsAsync()).granted) return;
    const token = changed || await nativeToken();
    await client.put(endpoint,{platform:token.type,token:token.data});
    await SecureStore.setItemAsync(preference,session);
  });
}
/** Always forget the local opt-in on sign-out, including while offline. */
export function disablePush(client:ApiClient,logout=false) {
  return serial(async () => {
    try { await client.del(endpoint,{}); }
    catch (error) { if (!logout) throw error; }
    await SecureStore.deleteItemAsync(preference);
  });
}
