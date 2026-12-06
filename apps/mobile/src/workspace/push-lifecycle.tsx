import * as Notifications from 'expo-notifications';
import {router} from 'expo-router';
import {useEffect,useRef} from 'react';
import {$t} from '@/i18n';
import {useToast} from '@/ui/toast';
import {notificationRoute} from './notification-route';
import {channel,pushAvailable,refreshPush} from './push';
import {useSession} from './session';

Notifications.setNotificationHandler({handleNotification:async () => ({
  shouldShowBanner:true,shouldShowList:true,shouldPlaySound:true,shouldSetBadge:false
})});

/** Bind both warm and cold notification taps to the currently authenticated workspace. */
export function usePushLifecycle() {
  const {client,active,expired} = useSession(), toast = useToast();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!client || !active || expired || !pushAvailable) return;
    let live = true;
    const session = active.id+'.'+active.addedAt;
    const failed = () => {if (live) toast($t('无法更新设备推送注册'),true);};
    void channel().then(()=>refreshPush(client,session)).catch(failed);
    const tokens = Notifications.addPushTokenListener(token => {void refreshPush(client,session,token).catch(failed);});
    async function open(response:Notifications.NotificationResponse | null) {
      if (!response || !live || !client) return;
      const {request} = response.notification;
      try {
        const {installationId} = await client.get<{installationId:string}>('/api/bootstrap?view=shell');
        if (!live || handled.current === request.identifier) return;
        handled.current = request.identifier;
        const destination = notificationRoute(request.content.data || {},installationId);
        if (destination === 'other') toast($t('该通知来自另一个工作空间'),true);
        else if (destination) router.push(destination);
        if (Notifications.getLastNotificationResponse()?.notification.request.identifier === request.identifier) Notifications.clearLastNotificationResponse();
      } catch { if (live) toast($t('无法打开通知，请检查工作空间连接'),true); }
    }
    const taps = Notifications.addNotificationResponseReceivedListener(response => {void open(response);});
    void Notifications.getLastNotificationResponseAsync().then(open).catch(()=>{});
    return () => {live=false;tokens.remove();taps.remove();};
  },[client,active,expired,toast]);
}
