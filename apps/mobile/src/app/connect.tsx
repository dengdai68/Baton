import { WorkspaceSwitcher } from '@/workspace/switcher';
import { Redirect, router, Stack, useLocalSearchParams } from 'expo-router';
import { useState, useEffect } from 'react';
import { Alert, AppState, Keyboard, Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Transport from 'baton-transport';
import { $t, useLocale } from '@/i18n';
import { Check, ChevronDown, ChevronLeft, Minus, Plus, ScanQrCode } from 'lucide-react-native';
import { workspaceStore } from '@/workspace/store';
import { HeaderButton, headerLeftOptions, headerRightOptions } from '@/ui/header';
import { Button } from '@/ui/button';
import { TextField } from '@/ui/form';
import { Notice } from '@/ui/states';
import { Txt } from '@/ui/text';
import { useTheme } from '@/theme';
import { localHttpSuggestion, loginOrigin } from '@/workspace/link';
import { useSession } from '@/workspace/session';

type Health = 'ready' | 'offline' | 'unavailable';
function HealthDot({state}: {state?: Health}) {
  const { colors } = useTheme();
  const backgroundColor = state === undefined ? colors.textDisabled : state === 'ready' ? colors.stDone : colors.stFailed;
  return <View style={{width:7,height:7,borderRadius:4,backgroundColor}}/>;
}

async function workspaceHealth(origin: string): Promise<Health> {
  try {
    const cert = origin.startsWith('https://') ? await Transport.inspectCertificate(origin) : null;
    const response = await Transport.request({url:origin+'/healthz', pin:cert?.fingerprint, timeout:4});
    const data = JSON.parse(response.body || '{}');
    if (data.service === 'baton-workspace') {
      if (response.status === 200 && data.status === 'ready') return 'ready';
      if (response.status === 503 && data.status === 'unavailable') return 'unavailable';
    }
  } catch {}
  return 'offline';
}
function confirmCertificate(origin: string, fingerprint: string) {
  return new Promise<boolean>(resolve => Alert.alert($t('确认服务器证书'), origin + '\nSHA-256\n' + fingerprint, [
    {text:$t('取消'), style:'cancel', onPress:()=>resolve(false)},
    {text:$t('信任并登录'), onPress:()=>resolve(true)},
  ]));
}
export default function Connect() {
  useLocale();
  const {add,workspace}=useLocalSearchParams<{add?:string;workspace?:string}>();
  const { ready, active, login,workspaces } = useSession();
  const target=workspaces.find(w=>w.id===workspace);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [address, setAddress] = useState('');
  const [addresses, setAddresses] = useState<string[]>([]);
  const [health, setHealth] = useState<Record<string, Health>>({});
  const [choosing, setChoosing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [checkingAddress, setCheckingAddress] = useState(false);
  const [addressHint, setAddressHint] = useState('');
  const [draft, setDraft] = useState('');
  const [addressError, setAddressError] = useState('');
  useEffect(() => {
    let mounted = true;
    void workspaceStore.addresses().then(list => {
      if (mounted) { setAddresses(list); setAddress(target?.origin || list[0] || ''); }
    });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    let mounted = true, checking = false;
    async function refresh() {
      if (checking || AppState.currentState === 'background') return;
      checking = true;
      await Promise.all(addresses.map(async origin => {
        const state = await workspaceHealth(origin);
        if (mounted) setHealth(previous => ({...previous,[origin]:state}));
      }));
      checking = false;
    }
    void refresh();
    const timer = setInterval(refresh,15000);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { mounted=false; clearInterval(timer); subscription.remove(); };
  }, [addresses]);
  const status = (origin: string) => health[origin] === undefined ? $t('检测中') : health[origin] === 'ready' ? $t('健康') : health[origin] === 'unavailable' ? $t('服务未就绪') : $t('无法连接');
  function startAdd() { setChoosing(false); Keyboard.dismiss(); setDraft(''); setAddressHint(''); setAddressError(''); setAdding(true); }
  async function addAddress() {
    if (checkingAddress) return;
    setCheckingAddress(true); setAddressError('');
    try {
      const origin = loginOrigin(draft);
      const suggestion = await localHttpSuggestion(draft,
        async candidate => { try { await Transport.inspectCertificate(candidate); return true; } catch { return false; } },
        async candidate => (await workspaceHealth(candidate)) !== 'offline');
      if (suggestion) {
        setDraft(suggestion);
        setAddressHint($t('检测到局域网 HTTP 服务。确认添加后，登录信息将通过此地址明文传输。'));
        return;
      }
      setAddresses(await workspaceStore.remember(origin));
      setAddress(origin); setAdding(false);
    } catch { setAddressError($t('请输入有效的工作空间地址')); }
    finally { setCheckingAddress(false); }
  }
  async function removeAddress(origin: string) {
    setRemoving(true);
    try {
      const remaining = await workspaceStore.forget(origin);
      setAddresses(remaining);
      setAddress(current => current === origin ? remaining[0] || '' : current);
      setHealth(current => { const next = {...current}; delete next[origin]; return next; });
      setError('');
    } catch { setError($t('保存失败，已恢复原设置；请重新选择。')); }
    finally { setRemoving(false); }
  }
  const [name, setName] = useState(target?.user || '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!ready) return null;
  if (active && !add) return <Redirect href="/tasks" />;
  async function submit() {
    if (busy || !address || !name.trim() || !password) return;
    Keyboard.dismiss(); setChoosing(false);
    setBusy(true); setError('');
    try {
      const origin = loginOrigin(address);
      const cert = origin.startsWith('https://') ? await Transport.inspectCertificate(origin) : null;
      if (cert && !cert.trusted && !await confirmCertificate(origin, cert.fingerprint)) return;
      await login(origin, name.trim(), password, cert?.fingerprint ?? null,target?.id);
      setPassword('');router.dismissAll();router.replace(add?'/more':'/tasks');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function goBack() {
    Keyboard.dismiss();
    if (router.canGoBack()) router.back();
    else router.replace(active ? '/more' : '/connect');
  }
  function scan() {
    Keyboard.dismiss();
    router.push('/scan');
  }
  return <>
    {!!add && <Stack.Screen options={{
      headerShown: true, headerTransparent: false, headerBackVisible: false,
      title: $t('添加工作空间'),
      ...headerLeftOptions(<HeaderButton icon={ChevronLeft} label={$t('后退')} onPress={goBack} disabled={busy}/>),
      ...headerRightOptions(<HeaderButton icon={ScanQrCode} label={$t('扫码配对')} onPress={scan} disabled={busy}/>),
    }}/>}
    <ScrollView keyboardShouldPersistTaps="handled" style={{backgroundColor:colors.bgCanvas}} contentContainerStyle={{paddingTop:add ? 24 : insets.top+40,paddingHorizontal:add ? 16 : 24,paddingBottom:32}}>
    <View style={{gap:12,width:'100%',maxWidth:480,alignSelf:'center'}}>
      {!add && <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between'}}>
        <Txt variant="display" weight="semibold">{$t('登录')}</Txt>
        <Pressable accessibilityRole="button" accessibilityLabel={$t('扫码配对')} disabled={busy}
          onPress={scan}
          style={{minWidth:44,minHeight:44,alignItems:'flex-end',justifyContent:'center'}}>
          <ScanQrCode size={24} color={colors.accentText}/>
        </Pressable>
      </View>}
      {!!workspaces.length && !add && <WorkspaceSwitcher initial/>}
      <Txt>{$t('用户名')}</Txt><TextField testID="workspace-username" accessibilityLabel={$t('用户名')} value={name} onFocus={()=>setChoosing(false)} onChangeText={setName} autoCapitalize="none" autoCorrect={false} textContentType="username" />
      <Txt>{$t('密码')}</Txt><TextField testID="workspace-password" accessibilityLabel={$t('密码')} value={password} onFocus={()=>setChoosing(false)} onChangeText={setPassword} secureTextEntry textContentType="password" returnKeyType="go" onSubmitEditing={submit}/>
      {error ? <Notice tone="failed" text={error}/> : null}
      <Button variant="primary" size="lg" label={$t(busy?'正在登录…':'登录')} disabled={busy||removing||!address.trim()||!name.trim()||!password} onPress={submit}/>
      <Pressable accessibilityRole="button" accessibilityLabel={$t('选择工作空间')}
        accessibilityState={{expanded:choosing,disabled:busy || removing}}
        accessibilityValue={{text:address ? address+' · '+status(address) : ''}} disabled={busy || removing}
        onPress={()=>{ Keyboard.dismiss(); setChoosing(open=>!open); }}
        style={{alignSelf:'center',maxWidth:'100%',flexDirection:'row',alignItems:'center',gap:6,minHeight:44,paddingHorizontal:8}}>
        <Txt variant="small" tone="secondary" numberOfLines={1}>{$t('工作空间')}</Txt>
        {address ? <HealthDot state={health[address]}/> : null}
        <Txt variant="small" color={colors.accentText} numberOfLines={1} style={{flexShrink:1}}>{address || $t('选择工作空间')}</Txt>
        <ChevronDown size={14} color={colors.textSecondary}/>
      </Pressable>
      {choosing && <View style={{backgroundColor:colors.bgRaised,borderWidth:1,borderColor:colors.border,borderRadius:8,paddingHorizontal:6}}>
        {addresses.map(origin => <View key={origin} style={{flexDirection:'row',alignItems:'center'}}>
          <Pressable accessibilityRole="button" accessibilityLabel={origin+' · '+status(origin)} accessibilityState={{selected:address===origin}}
            disabled={removing} onPress={()=>{setAddress(origin);setError('');setChoosing(false);}}
            style={{flex:1,minWidth:0,minHeight:44,paddingHorizontal:8,flexDirection:'row',alignItems:'center',gap:7}}>
            <HealthDot state={health[origin]}/>
            <Txt variant="small" numberOfLines={1} style={{flexShrink:1}}>{origin}</Txt>
            {origin===address && <Check size={14} color={colors.accentText}/>}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={$t('移除')+' '+origin} disabled={removing}
            onPress={()=>void removeAddress(origin)} style={{width:44,height:44,alignItems:'center',justifyContent:'center'}}>
            <Minus size={16} color={colors.textSecondary}/>
          </Pressable>
        </View>)}
        <Pressable accessibilityRole="button" disabled={removing} onPress={startAdd}
          style={{minHeight:44,paddingHorizontal:8,flexDirection:'row',alignItems:'center',gap:7,borderTopWidth:addresses.length ? 1 : 0,borderTopColor:colors.border}}>
          <Plus size={16} color={colors.accentText}/><Txt variant="small" tone="accent" numberOfLines={1}>{$t('添加工作空间')}</Txt>
        </Pressable>
      </View>}
      <Modal visible={adding} transparent animationType="fade" onRequestClose={()=>{ if (!checkingAddress) setAdding(false); }}>
        <View style={{flex:1,backgroundColor:'rgba(0,0,0,0.32)',justifyContent:'center',padding:24}}>
          <View accessibilityViewIsModal style={{width:'100%',maxWidth:420,alignSelf:'center',backgroundColor:colors.bgRaised,borderRadius:14,padding:20,gap:12}}>
            <Txt variant="titleSm" weight="semibold">{$t('添加工作空间')}</Txt>
            <Txt variant="small">{$t('工作空间地址')}</Txt>
            <TextField testID="workspace-address" autoFocus accessibilityLabel={$t('工作空间地址')} value={draft} editable={!checkingAddress} onChangeText={value=>{setDraft(value);setAddressHint('');setAddressError('');}} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="https://www.baton.com" onSubmitEditing={addAddress}/>
            {addressHint ? <Txt variant="small" tone="secondary">{addressHint}</Txt> : null}
            {addressError ? <Notice tone="failed" text={addressError}/> : null}
            <View style={{flexDirection:'row',justifyContent:'flex-end',gap:8}}>
              <Button label={$t('取消')} disabled={checkingAddress} onPress={()=>setAdding(false)}/><Button variant="primary" label={$t(checkingAddress ? '检测中' : '添加')} disabled={checkingAddress||!draft.trim()} onPress={addAddress}/>
            </View>
          </View>
        </View>
      </Modal>

    </View></ScrollView></>;
}
