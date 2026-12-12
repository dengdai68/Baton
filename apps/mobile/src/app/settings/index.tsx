import * as Notifications from 'expo-notifications';
import { router, Stack, useFocusEffect } from 'expo-router';
import { Bell, Cpu, KeyRound, LogOut, ScrollText, SlidersHorizontal, SquareTerminal, SunMoon } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { Alert, AppState, Pressable, View } from 'react-native';

import { themeName } from '@/features/settings';
import { $t, LOCALE_NAMES, useLocale } from '@/i18n';
import { usePreferences, useTheme } from '@/theme';
import { GroupedPage, GroupedRow, GroupedSection, IconTile } from '@/ui/grouped';
import { Txt } from '@/ui/text';
import { pushAvailable, useNotificationsAllowed } from '@/workspace/push';
import { useSession } from '@/workspace/session';

function useNotificationSummary() {
  const allowed = useNotificationsAllowed();
  const [denied, setDenied] = useState(false);
  useFocusEffect(useCallback(() => {
    if (!pushAvailable || !allowed) return;
    let current = true;
    const update = () => void Notifications.getPermissionsAsync().then(({ granted }) => {
      if (current) setDenied(!granted);
    }).catch(() => { if (current) setDenied(false); });
    update();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') update(); });
    return () => { current = false; subscription.remove(); };
  }, [allowed]));
  return allowed === false ? $t('已关闭') : allowed ? (pushAvailable && denied ? $t('系统未授权') : $t('已启用')) : null;
}

export default function Settings() {
  const locale = useLocale();
  const { active,leave } = useSession();
  const { preferences } = usePreferences();
  const { colors, metrics } = useTheme();
  const notificationSummary = useNotificationSummary();
  const go = (path: Parameters<typeof router.push>[0]) => () => router.push(path);
  const row = (Icon: typeof SunMoon, title: string, path: Parameters<typeof router.push>[0], value?: string | null) => (
    <GroupedRow leading={<IconTile icon={Icon} tone="neutral" />} title={title} titleLines={0} value={value} valueLines={0} onPress={go(path)} />
  );
  const signOut = () => Alert.alert($t('退出登录'), $t('退出「{0}」在这台手机上的登录？服务器数据将保留。',[active?.name]), [
    { text: $t('取消'), style: 'cancel' },
    { text: $t('退出登录'), style: 'destructive', onPress: async () => {
      try { await leave(); router.dismissAll(); router.replace('/connect'); }
      catch (error) { Alert.alert($t('退出登录'), (error as Error).message); }
    } },
  ]);
  return (
    <GroupedPage>
      <Stack.Screen options={{ title: $t('设置') }} />
      <GroupedSection title={$t('这台手机')}>
        {row(SlidersHorizontal, $t('常规'), '/settings/general', LOCALE_NAMES[locale] || locale)}
        {row(SunMoon, $t('外观'), '/settings/appearance', themeName(preferences.theme))}
        {row(Bell, $t('通知'), '../settings/notifications', notificationSummary)}
      </GroupedSection>
      <GroupedSection title={$t('工作空间配置')} titleLines={0}
        action={<Txt variant="small" tone="secondary" style={{ flexShrink: 1, textAlign: 'right' }}>{$t('在 Mac 管理')}</Txt>}>
        {row(Cpu, $t('运行时'), '/settings/runtime')}
        {row(SquareTerminal, 'CLI', '/settings/cli')}
        {row(KeyRound, $t('仓库访问'), '/settings/repositories')}
        {row(ScrollText, $t('运行日志'), '/settings/logs')}
      </GroupedSection>
      <View style={{ marginHorizontal: 16, marginTop: 16, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 6 }}>
        <Pressable accessibilityRole="button" onPress={signOut} style={({ pressed }) => ({
          alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8,
          borderRadius: metrics.radius.md, backgroundColor: pressed ? colors.bgHover : 'transparent',
        })}>
          <LogOut size={18} color={colors.stFailed} strokeWidth={1.8} />
          <Txt tone="danger" weight="semibold" style={{ flexShrink: 1 }}>{$t('退出登录')}</Txt>
        </Pressable>
      </View>
    </GroupedPage>
  );
}
