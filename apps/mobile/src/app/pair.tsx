import { router,useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/ui/button';
import { Txt } from '@/ui/text';
import { onPairingLink, takePairingLink } from '@/workspace/link';
import { useSession } from '@/workspace/session';
import { $t } from '@/i18n';

export default function Pair() {
  const {workspace}=useLocalSearchParams<{workspace?:string}>();
  const {ready, active, pair} = useSession();
  const [status,setStatus] = useState('');
  const [busy,setBusy] = useState(false);
  const running = useRef(false);
  const insets = useSafeAreaInsets();
  async function redeem(link: string) {
    if (running.current) return;
    running.current = true; setBusy(true); setStatus($t('正在验证 Mac 并登录…'));
    try { await pair(link,workspace); router.dismissAll();router.replace(active?'/more':'/tasks'); }
    catch (error) {setStatus((error as Error).message);}
    finally {running.current = false; setBusy(false);}
  }
  useEffect(() => {
    if (!ready) return;
    const consume = () => {
      if (running.current) return;
      const link = takePairingLink();
      if (link) void redeem(link);
    };
    consume();
    return onPairingLink(consume);
  },[ready]);
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingTop:insets.top+36,paddingHorizontal:24,gap:16}}>
    <Txt variant="display">{$t('扫码配对')}</Txt>
    <Button label={$t('扫描 Mac 上的配对二维码')} disabled={busy || !ready} onPress={()=>router.replace({pathname:'/scan',params:workspace?{workspace}:{}})}/>
    {status ? <Txt>{status}</Txt> : null}
    <Button label={$t('返回')} disabled={busy} onPress={()=>router.replace('/connect')}/>
  </ScrollView>;
}
