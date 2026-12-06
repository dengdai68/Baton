import * as Notifications from 'expo-notifications';
import {Stack} from 'expo-router';
import {useCallback,useEffect,useState} from 'react';
import {AppState,Linking} from 'react-native';
import {$t,useLocale} from '@/i18n';
import {GroupedPage,GroupedRow,GroupedSection} from '@/ui/grouped';
import {useToast} from '@/ui/toast';
import {useSession} from '@/workspace/session';
import {disablePush,enablePush,enrolled,pushAvailable} from '@/workspace/push';

/** Display native permission and this session's enrollment separately. */
export default function NotificationSettings() {
  useLocale();
  const {client,active} = useSession(), toast = useToast();
  const [permission,setPermission] = useState(''), [on,setOn] = useState(false), [busy,setBusy] = useState(false);
  const [missing,setMissing] = useState(!pushAvailable);
  const session = active?.id+'.'+active?.addedAt;
  const load = useCallback(async () => {
    try { setPermission((await Notifications.getPermissionsAsync()).status); setOn(await enrolled(session)); }
    catch { setMissing(true); }
  },[session]);
  useEffect(() => {
    void load();
    const sub = AppState.addEventListener('change',state=>{if (state === 'active') void load();});
    return () => sub.remove();
  },[load]);
  // Change only this phone’s enrollment, then refresh native permission state.
  async function toggle() {
    if (!client || busy) return;
    setBusy(true);
    try { if (on) await disablePush(client); else await enablePush(client,session); }
    catch (error) {
      if ((error as Error).message === $t('此安装包未配置推送')) setMissing(true);
      else toast((error as Error).message,true);
    } finally { await load();setBusy(false); }
  }
  return <GroupedPage><Stack.Screen options={{title:$t('通知')}}/>
    <GroupedSection title={$t('手机推送')} footer={missing ? $t('此安装包未配置推送') : undefined}>
      <GroupedRow title={$t('系统通知权限')} value={permission === 'granted' ? $t('已允许') : permission === 'denied' ? $t('已拒绝') : $t('未授权')}/>
      {permission === 'denied' && <GroupedRow title={$t('前往系统设置')} onPress={()=>void Linking.openSettings()}/>}
      <GroupedRow title={on ? $t('关闭推送') : $t('开启推送')} value={on ? $t('已注册') : $t('未注册')}
        onPress={!client || busy || (missing && !on) ? undefined : ()=>void toggle()}/>
    </GroupedSection></GroupedPage>;
}
