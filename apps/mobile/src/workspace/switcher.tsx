import { router } from 'expo-router';
import { Check, ChevronDown, MoreHorizontal, Plus, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Modal, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { $t } from '@/i18n';
import { useTheme } from '@/theme';
import { IconButton } from '@/ui/icon-button';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { type Reach, useSession } from './session';
import type { SavedWorkspace } from './store';

function Dot({state}:{state:Reach}) {
  const {colors}=useTheme();
  return <View style={{width:7,height:7,borderRadius:4,backgroundColor:state==='online'?colors.stDone:state==='offline'?colors.stFailed:colors.textDisabled}}/>;
}
const description=(state:Reach)=>$t(({connecting:'正在连接',online:'已连通',offline:'暂时无法连接',unknown:'尚未验证',expired:'需要重新授权',certificate:'需要核对证书'})[state]);

export function WorkspaceSwitcher({compact=false,initial=false}:{compact?:boolean;initial?:boolean}) {
  const {active,workspaces,reach,probe,switchTo,leave}=useSession();
  const {colors,metrics}=useTheme(), insets=useSafeAreaInsets(), toast=useToast();
  const [open,setOpen]=useState(initial),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [refreshing,setRefreshing]=useState(false);
  const ids=JSON.stringify(workspaces.map(w=>w.id));
  const generation=useRef(0);
  async function refresh(){
    const current=++generation.current;
    setRefreshing(true);
    const list:string[]=JSON.parse(ids);
    for(let i=0;i<list.length && generation.current===current;i+=3)
      await Promise.allSettled(list.slice(i,i+3).map(probe));
    if(generation.current===current)setRefreshing(false);
  }
  useEffect(()=>{
    if(!open)return;
    void refresh();
    const sub=AppState.addEventListener('change',s=>{if(s==='active')void refresh();});
    return ()=>{generation.current++;sub.remove();};
  },[open,ids,probe]);
  function close(){setOpen(false);setError('');}
  function connect(w?:SavedWorkspace,scan=false){
    close();
    router.push(scan?{pathname:'/scan',params:w?{workspace:w.id}:{}}:{pathname:'/connect',params:{add:'1',...(w?{workspace:w.id}:{})}});
  }
  async function choose(w:SavedWorkspace){
    const status=reach(w.id);
    if(status==='expired'||status==='certificate'){connect(w,!!w.relay);return;}
    if(active?.id===w.id && status==='online'){close();return;}
    setBusy(w.id);setError('');
    try {
      await switchTo(w.id);close();
      router.dismissAll();router.replace('/more');
      toast($t('已切换到「{0}」',[w.name]));
    } catch(e){setError(w.name+' · '+(e as Error).message+' · '+$t('点按重试'));}
    finally {setBusy('');}
  }
  function manage(w:SavedWorkspace){
    Alert.alert(w.name,w.user+' · '+(w.relay || w.origin),[
      {text:$t('移除此工作空间'),style:'destructive',onPress:()=>Alert.alert($t('移除「{0}」？',[w.name]),$t('仅移除这台手机上的登录。服务器数据将保留。离线时可在 Mac 上撤销设备授权。'),[
        {text:$t('取消'),style:'cancel'},
        {text:$t('移除'),style:'destructive',onPress:async()=>{
          try{await leave(w.id,true);if(w.id===active?.id){close();router.dismissAll();router.replace('/connect');}}
          catch(e){setError((e as Error).message);}
        }},
      ])},
      {text:$t('取消'),style:'cancel'},
    ]);
  }
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={compact && active ? [active.name,description(reach(active.id)),$t('切换工作空间')].join('，'):$t('管理工作空间')}
      style={{minHeight:44,justifyContent:'center',...(compact?{flex:1}:{} )}} onPress={()=>setOpen(true)}>
      {compact && <Txt tone="secondary" variant="small">{active && reach(active.id)==='connecting' ? $t('正在连接') : $t('当前工作空间')}</Txt>}
      <View style={{flexDirection:'row',alignItems:'center',gap:7}}>
        {compact && active && <Dot state={reach(active.id)}/>}
        <Txt weight="semibold" style={{flexShrink:1}}>{compact?active?.name:$t('管理工作空间')}</Txt>
        <ChevronDown size={15} color={colors.textSecondary}/>
      </View>
    </Pressable>
    <Modal transparent visible={open} animationType="slide" onRequestClose={()=>{if(!busy)close();}}>
      <View style={{flex:1,justifyContent:'flex-end',backgroundColor:'rgba(0,0,0,0.35)'}}>
        <Pressable accessible={false} disabled={!!busy} onPress={close} style={{flex:1}}/>
        <View accessibilityViewIsModal style={{backgroundColor:colors.bgCanvas,borderTopLeftRadius:metrics.radius.lg,borderTopRightRadius:metrics.radius.lg,maxHeight:'80%',paddingHorizontal:20,paddingBottom:Math.max(16,insets.bottom)}}>
          <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingVertical:6}}>
            <Txt variant="titleSm" weight="semibold">{$t('工作空间')}</Txt>
            <IconButton icon={X} label={$t('关闭')} onPress={close} disabled={!!busy}/>
          </View>
          <ScrollView refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh}/>}>
            <Pressable accessibilityRole="button" disabled={!!busy} onPress={()=>connect()} style={{flexDirection:'row',gap:8,alignItems:'center',minHeight:48}}>
              <Plus size={18} color={colors.accentText}/><Txt tone="accent">{$t('添加工作空间')}</Txt>
            </Pressable>
            {workspaces.map(w=>{
              const state=reach(w.id), selected=w.id===active?.id;
              return <View key={w.id} style={{flexDirection:'row',alignItems:'center',borderTopWidth:1,borderColor:colors.borderSubtle}}>
                <Pressable accessibilityRole="button" accessibilityState={{selected,disabled:!!busy}} accessibilityLabel={[w.name,w.user,description(state),selected?$t('当前'):''].join('，')}
                  disabled={!!busy} onPress={()=>choose(w)} style={{flex:1,minHeight:56,flexDirection:'row',alignItems:'center',gap:10,paddingVertical:6}}>
                  <Dot state={state}/><View style={{flex:1}}><Txt weight="semibold">{w.name}</Txt>
                    <Txt variant="small" tone="secondary">{w.user}{busy===w.id?' · '+$t('正在验证…'):state==='connecting'||state==='expired'||state==='certificate'?' · '+description(state):''}</Txt>
                  </View>{selected && <Check size={18} color={colors.accentText}/>}
                </Pressable><IconButton icon={MoreHorizontal} label={w.name+' · '+$t('空间信息')} disabled={!!busy} onPress={()=>manage(w)}/>
              </View>;
            })}
            {!!error && <Txt tone="danger" accessibilityLiveRegion="polite">{error}</Txt>}
          </ScrollView>
        </View>
      </View>
    </Modal>
  </>;
}
