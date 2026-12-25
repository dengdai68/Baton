// The More tab is a read-only directory; the tab bar is owned by WorkspaceLayout.
import { router, Stack } from 'expo-router';
import { ChevronRight, Settings } from 'lucide-react-native';
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { DirectoryKind } from '@/features/directory/api';
import { directoryIcons, directoryGroup, directoryTab } from '@/features/directory/views';
import { WorkspaceSwitcher } from '@/workspace/switcher';
import { $t, useLocale } from '@/i18n';
import { useTheme } from '@/theme';
import { tabHeaderGap } from '@/ui/header';
import { IconTile } from '@/ui/grouped';
import { IconButton } from '@/ui/icon-button';
import { Txt } from '@/ui/text';

const SECTIONS: DirectoryKind[] = ['agents', 'workflows', 'plugins'];
const PAGE_GUTTER = 16;
const CARD_GAP = 8;

function DirectoryCard({ kind }: { kind: DirectoryKind }) {
  const { colors, metrics } = useTheme();
  const group = directoryGroup(kind);
  const summary = kind === 'workflows' ? $t('步骤与交接') : group.kinds.map(directoryTab).join(' · ');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={group.title} accessibilityHint={summary}
      onPress={() => router.push({ pathname: '/directory', params: { kind } })}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 72,
        paddingHorizontal: 14, paddingVertical: 12, borderRadius: metrics.radius.lg,
        borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.bgHover : colors.bgRaised,
      })}>
      <IconTile icon={directoryIcons[kind]} tone="neutral" size={34} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Txt weight="semibold" numberOfLines={1}>{group.title}</Txt>
        <Txt variant="small" tone="secondary" numberOfLines={1}>{summary}</Txt>
      </View>
      <ChevronRight size={18} color={colors.textSecondary} />
    </Pressable>
  );
}

export default function More() {
  useLocale();
  const { colors, type } = useTheme();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bgSubtle }} contentContainerStyle={{
      paddingTop: tabHeaderGap + 6, paddingBottom: 20, paddingLeft: insets.left + PAGE_GUTTER,
      paddingRight: insets.right + PAGE_GUTTER, gap: 18,
    }}>
      <Stack.Screen options={{ headerShown: true, title: $t('更多') }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <WorkspaceSwitcher compact />
        <IconButton icon={Settings} label={$t('设置')} tone="neutral" size={44} iconSize={Math.min(32, Math.round(type.body.size * fontScale * 1.2))} onPress={() => router.push('/settings')} />
      </View>
      <View style={{ gap: CARD_GAP }}>
        <Txt accessibilityRole="header" variant="small" weight="semibold" style={{ paddingHorizontal: 2 }}>{$t('组织')}</Txt>
        {SECTIONS.map(kind => <DirectoryCard key={kind} kind={kind} />)}
      </View>
    </ScrollView>
  );
}
