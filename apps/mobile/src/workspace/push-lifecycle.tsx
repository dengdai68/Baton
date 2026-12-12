import * as Notifications from 'expo-notifications';
import {router} from 'expo-router';
import {useEffect,useRef,useState} from 'react';
import {Alert,AppState,Pressable} from 'react-native';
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
  const session = useSession(), toast = useToast();
  const {client,active,expired,ready} = session;
  const latest=useRef(session);
  latest.current=session;
  const [pending,setPending]=useState<{id:string;data:Record<string,unknown>;installation:string}|null>(null);
  useEffect(()=>{
    if(!pending || active?.id!==pending.id)return;
    const destination=notificationRoute(pending.data,pending.installation);
    setPending(null);
    if(destination && destination!=='other'){router.dismissAll();router.replace(destination);}
  },[active?.id,pending]);
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!client || !active || expired || !pushAvailable) return;
    let live = true;
    const session = active.id+'.'+active.addedAt;
    const failed = () => {if (live) toast($t('无法更新设备推送注册'),true);};
    const sync = () => {void channel().then(()=>live ? refreshPush(client,session) : undefined).catch(failed);};
    sync();
    const appState = AppState.addEventListener('change',state=>{if(state === 'active') sync();});
    const tokens = Notifications.addPushTokenListener(token => {void refreshPush(client,session,token).catch(failed);});
    return () => {live=false;tokens.remove();appState.remove();};
  },[client,active,expired,toast]);
  useEffect(()=>{
    if(!ready || !pushAvailable)return;
    let live=true;
    async function open(response:Notifications.NotificationResponse | null) {
      if (!response || !live) return;
      const {request} = response.notification;
      try {
        if(handled.current===request.identifier)return;
        handled.current=request.identifier;
        const data=request.content.data || {};
        const current=latest.current;
        const candidates=current.workspaces.filter(w=>w.installationId===data.installationId);
        // A native payload identifies an installation, not an account on that installation.
        if(new Set(candidates.map(w=>w.user)).size>1){
          toast($t('请在对应账号中打开这条通知'),true);
          return;
        }
        const target=candidates.find(w=>w.id===current.active?.id) ?? candidates[0];
        if(target && target.id!==current.active?.id){
          Alert.alert($t('切换工作空间'),$t('切换到「{0}」后打开这条通知？',[target.name]),[
            {text:$t('取消'),style:'cancel'},
            {text:$t('切换'),onPress:async()=>{
              try{
                const installation=await latest.current.switchTo(target.id);
                if(live)setPending({id:target.id,data,installation});
              }catch{toast($t('无法打开通知，请检查工作空间连接'),true);}
            }},
          ]);
        }else if(current.active && (target || !current.active.installationId)){
          const id=current.active.id;
          const destination=notificationRoute(data,await current.probe(id));
          if(live && latest.current.active?.id===id){
            if(destination && destination!=='other')router.push(destination);
            else toast($t('该通知来自另一个工作空间'),true);
          }
        }else toast($t('此通知的工作空间尚未登录'),true);
        if (Notifications.getLastNotificationResponse()?.notification.request.identifier === request.identifier) Notifications.clearLastNotificationResponse();
      } catch { if (live) toast($t('无法打开通知，请检查工作空间连接'),true); }
    }
    const taps = Notifications.addNotificationResponseReceivedListener(response => {void open(response);});
    void Notifications.getLastNotificationResponseAsync().then(open).catch(()=>{});
    return () => {live=false;taps.remove();};
  },[ready,toast]);
}
