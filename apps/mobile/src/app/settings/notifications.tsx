import * as Notifications from 'expo-notifications';
import {Stack} from 'expo-router';
import {Bell, Settings} from 'lucide-react-native';
import {useCallback,useEffect,useRef,useState} from 'react';
import {AppState,Linking,Switch} from 'react-native';

import {$t,useLocale} from '@/i18n';
import {useTheme} from '@/theme';
import {GroupedPage,GroupedRow,GroupedSection} from '@/ui/grouped';
import {useToast} from '@/ui/toast';
import {channel,notificationsAllowed,refreshPush,setNotificationsAllowed,useNotificationsAllowed} from '@/workspace/push';
import {useSession} from '@/workspace/session';

export default function NotificationSettings() {
  useLocale();
  const {client,active} = useSession();
  const allowed = useNotificationsAllowed();
  const {colors} = useTheme();
  const toast = useToast();
  const [permission,setPermission] = useState<Notifications.NotificationPermissionsStatus | null>(null);
  const [busy,setBusy] = useState(false);
  const editing = useRef(false);
  const load = useCallback(async () => {
    try {
      await notificationsAllowed();
      setPermission(await Notifications.getPermissionsAsync());
    } catch (error) { toast((error as Error).message,true); }
  },[toast]);
  useEffect(() => {
    void load();
    const subscription = AppState.addEventListener('change',state=>{if (state === 'active') void load();});
    return () => subscription.remove();
  },[load]);

  async function change(value:boolean) {
    if (!client || !active || editing.current) return;
    editing.current = true;
    setBusy(true);
    try {
      await setNotificationsAllowed(client,value);
      if (value) {
        await channel();
        let result = await Notifications.getPermissionsAsync();
        if (!result.granted && !result.canAskAgain) {
          await Linking.openSettings();
        } else {
          if (!result.granted) result = await Notifications.requestPermissionsAsync({ios:{allowAlert:true,allowSound:true,allowBadge:false}});
          setPermission(result);
          if (result.granted) await refreshPush(client,active.id+'.'+active.addedAt);
        }
      }
    } catch (error) { toast((error as Error).message,true); }
    finally { editing.current = false; setBusy(false); }
  }
  return <GroupedPage><Stack.Screen options={{title:$t('通知')}}/>
    <GroupedSection>
      <GroupedRow icon={Bell} title={$t('允许通知')} subtitle={$t('接收员工消息和任务提醒。')} titleLines={2} numberOfLines={2}
        trailing={<Switch accessibilityLabel={$t('允许通知')} value={allowed === true} disabled={busy || allowed === null || !client}
          trackColor={{true:colors.accent}} onValueChange={value=>void change(value)}/>}/>
      {allowed && permission && !permission.granted &&
        <GroupedRow icon={Settings} title={permission.canAskAgain ? $t('授权系统通知') : $t('前往系统设置')}
          onPress={busy ? undefined : ()=>void change(true)}/>}
    </GroupedSection>
  </GroupedPage>;
}
