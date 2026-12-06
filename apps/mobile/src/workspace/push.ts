import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import {Platform} from 'react-native';
import type {ApiClient} from '@/api/client';
import {$t} from '@/i18n';

// Push is a build-time opt-in on both platforms (app.config.ts sets extra.androidPush
// from BATON_MOBILE_PUSH). A build without it has no APNs entitlement or FCM config,
// so push stays off and the UI shows "push not configured in this build".
const pushConfigured = Constants.expoConfig?.extra?.androidPush === true;
export const pushAvailable = (Platform.OS === 'ios' || Platform.OS === 'android') && pushConfigured;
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
/** Request native alert permission and persist opt-in after the workspace accepts the token. */
export function enablePush(client:ApiClient,session:string) {
  return serial(async () => {
    // Never call the native push APIs in a build without push: there is no APNs
    // entitlement or FCM config, so registration would fail at signing/runtime.
    if (!pushAvailable) return false;
    await channel();
    const permission = await Notifications.requestPermissionsAsync({ios:{allowAlert:true,allowSound:true,allowBadge:false}});
    if (!permission.granted) return false;
    const token = await nativeToken();
    await client.put(endpoint,{platform:token.type,token:token.data});
    await SecureStore.setItemAsync(preference,session);
    return true;
  });
}
/** Update on launch and on rotation only while the user has opted in. */
export function refreshPush(client:ApiClient,session:string,changed?:Notifications.DevicePushToken) {
  return serial(async () => {
    if (!await enrolled(session)) return;
    const token = changed || await nativeToken();
    await client.put(endpoint,{platform:token.type,token:token.data});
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
