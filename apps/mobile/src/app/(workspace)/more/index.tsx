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
import { IconButton } from '@/ui/icon-button';
import { Txt } from '@/ui/text';

const SECTIONS: DirectoryKind[] = ['agents', 'workflows', 'plugins'];
const PAGE_GUTTER = 16;
const CARD_GAP = 8;

function DirectorySection({ title, kinds, columns }: { title: string; kinds: DirectoryKind[]; columns: 1 | 2 }) {
  const { colors, metrics } = useTheme();
  const card = (kind: DirectoryKind) => {
    const Icon = directoryIcons[kind];
    const group = directoryGroup(kind);
    const summary = kind === 'workflows' ? $t('步骤与交接') : group.kinds.map(directoryTab).join(' · ');
    return (
      <Pressable key={kind} accessibilityRole="button" accessibilityLabel={group.title} accessibilityHint={summary}
        onPress={() => router.push({ pathname: '/directory', params: { kind } })}
        style={({ pressed }) => ({
          flex: 1, minWidth: 0, minHeight: columns === 2 ? 100 : 84, padding: 11, borderRadius: metrics.radius.lg,
          borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.bgHover : colors.bgRaised,
        })}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 7 }}>
          <View style={{ width: 30, height: 30, borderRadius: metrics.radius.md, backgroundColor: colors.bgSubtle, alignItems: 'center', justifyContent: 'center' }}>
            <Icon size={19} color={colors.text} strokeWidth={1.8} />
          </View>
          <ChevronRight size={15} color={colors.textSecondary} />
        </View>
        <Txt weight="semibold">{group.title}</Txt>
        <Txt variant="small" tone="secondary" style={{ marginTop: 2 }}>{summary}</Txt>
      </Pressable>
    );
  };
  const rows = Array.from({ length: Math.ceil(kinds.length / columns) }, (_, i) => kinds.slice(i * columns, (i + 1) * columns));
  return (
    <View style={{ gap: CARD_GAP }}>
      <Txt accessibilityRole="header" variant="small" weight="semibold" style={{ paddingHorizontal: 2 }}>{title}</Txt>
      {rows.map((row) => <View key={row[0]} style={{ flexDirection: 'row', gap: CARD_GAP }}>{row.map(card)}</View>)}
    </View>
  );
}

export default function More() {
  useLocale();
  const { colors, type } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const columns = width - insets.left - insets.right - 2 * PAGE_GUTTER > 280 * Math.max(fontScale, 1) ? 2 : 1;
  return (
    <ScrollView style={{ backgroundColor: colors.bgSubtle }} contentContainerStyle={{
      paddingTop: insets.top + 12, paddingBottom: 20, paddingLeft: insets.left + PAGE_GUTTER,
      paddingRight: insets.right + PAGE_GUTTER, gap: 18,
    }}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <WorkspaceSwitcher compact />
        <IconButton icon={Settings} label={$t('设置')} tone="neutral" size={44} iconSize={Math.min(32, Math.round(type.body.size * fontScale * 1.2))} onPress={() => router.push('/settings')} />
      </View>
      <DirectorySection title={$t('组织')} kinds={SECTIONS} columns={columns} />
    </ScrollView>
  );
}
