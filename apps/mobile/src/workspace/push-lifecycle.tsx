import * as Notifications from 'expo-notifications';
import {router} from 'expo-router';
import {useEffect,useRef,useState} from 'react';
import {AppState,Pressable} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '@/theme';
import {Txt} from '@/ui/text';
import {$t} from '@/i18n';
import {useToast} from '@/ui/toast';
import {foregroundNotice,notificationDedupe,notificationRoute} from './notification-route';
import {channel,notificationsAllowed,pushAvailable,refreshPush} from './push';
import {useSession} from './session';

const firstPresentation = notificationDedupe();
Notifications.setNotificationHandler({handleNotification:async notification => {
  const data = notification.request.content.data;
  const show = await notificationsAllowed().catch(()=>false) && firstPresentation(data?.installationId, data?.noticeId);
  return {shouldShowBanner:show,shouldShowList:show,shouldPlaySound:show,shouldSetBadge:false};
}});

/** Keyed by login so pending banners and their navigation targets leave with the workspace. */
export function ForegroundNotifications() {
  const {subscribeAttention} = useSession();
  const [queue,setQueue] = useState<NonNullable<ReturnType<typeof foregroundNotice>>[]>([]);
  const current = queue[0];
  const {colors,metrics} = useTheme(), insets = useSafeAreaInsets();
  useEffect(() => subscribeAttention(raw => {
    const notice = foregroundNotice(raw,$t);
    if (notice && firstPresentation(notice.installationId,notice.id)) {
      setQueue(previous => [...previous.slice(-19), notice]);
    }
  }),[subscribeAttention]);
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => setQueue(previous => previous.filter(item=>item !== current)),6500);
    return () => clearTimeout(timer);
  },[current]);
  if (!current) return null;
  return <Pressable accessibilityRole="button" accessibilityLiveRegion="polite" accessibilityLabel={current.label}
    onPress={() => {setQueue(previous=>previous.filter(item=>item !== current));router.push(current.destination);}}
    style={{position:'absolute',top:insets.top+6,left:12,right:12,minHeight:44,justifyContent:'center',
      borderRadius:metrics.radius.md,paddingHorizontal:14,paddingVertical:10,backgroundColor:colors.bgRaised,
      borderWidth:1,borderColor:colors.border}}>
    <Txt variant="small" weight="semibold" numberOfLines={2}>{current.label}</Txt>
  </Pressable>;
}
/** Bind both warm and cold notification taps to the currently authenticated workspace. */
export function usePushLifecycle() {
  const {client,active,expired} = useSession(), toast = useToast();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!client || !active || expired || !pushAvailable) return;
    let live = true;
    const session = active.id+'.'+active.addedAt;
    const failed = () => {if (live) toast($t('无法更新设备推送注册'),true);};
    const sync = () => {void channel().then(()=>refreshPush(client,session)).catch(failed);};
    sync();
    const appState = AppState.addEventListener('change',state=>{if(state === 'active') sync();});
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
    return () => {live=false;tokens.remove();taps.remove();appState.remove();};
  },[client,active,expired,toast]);
}
