// Loading, empty and error are three distinct states; errors offer an in-place retry.
import { CircleAlert, type LucideIcon } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';

import { $t } from '@/i18n';
import { useTheme } from '@/theme';
import { Button } from './button';
import { Txt } from './text';

/** Keep the toolbar, filters and populated siblings interactive while one region loads. */
export function LoadingState({ label, screen = false, rows = 4 }: { label?: string; screen?: boolean; rows?: number }) {
  const { colors } = useTheme();
  const content = (
    <View accessibilityRole="progressbar" accessibilityLabel={label || $t('正在加载…')} accessibilityState={{ busy: true }}
      style={{ padding: 16, gap: 22, width: '100%' }}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ gap: 8 }}>
          <View style={{ width: i % 2 ? '46%' : '62%', height: 12, borderRadius: 5, backgroundColor: colors.bgActive }} />
          <View style={{ width: i % 2 ? '72%' : '88%', height: 9, borderRadius: 4, backgroundColor: colors.bgActive }} />
        </View>
      ))}
    </View>
  );
  return screen ? <ScrollView contentInsetAdjustmentBehavior="automatic">{content}</ScrollView> : content;
}

export function EmptyState({ icon: Icon, title, description, action }: { icon: LucideIcon; title: string; description?: string; action?: React.ReactNode }) {
  const { colors, metrics } = useTheme();
  return (
    <View style={{ paddingVertical: 48, paddingHorizontal: 32, alignItems: 'center', gap: 8 }}>
      <View style={{ width: 44, height: 44, borderRadius: metrics.radius.md, backgroundColor: colors.bgActive, alignItems: 'center', justifyContent: 'center', marginBottom: 4 }}>
        <Icon size={22} color={colors.textSecondary} strokeWidth={1.7} />
      </View>
      <Txt variant="titleSm" weight="semibold" style={{ textAlign: 'center' }}>{title}</Txt>
      {description ? <Txt tone="secondary" style={{ textAlign: 'center', maxWidth: 380 }}>{description}</Txt> : null}
      {action ? <View style={{ marginTop: 8 }}>{action}</View> : null}
    </View>
  );
}

/** Cached rows stay visible during refresh failures. Keep transport details out of the list. */
export function WorkspaceListError({ error, title, onRetry }: {
  error: Error & { code?: string | null }; title?: string; onRetry?: () => void;
}) {
  if (error.code !== 'NETWORK' && error.code !== 'TRANSPORT') {
    return onRetry ? <ErrorState title={title} message={error.message} onRetry={onRetry} />
      : <Txt tone="tertiary">{error.message}</Txt>;
  }
  return (
    <View style={{ alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16, gap: 8 }}>
      <Txt accessibilityRole="alert" variant="small" weight="medium" tone="danger" style={{ textAlign: 'center' }}>
        {$t('工作空间连接失败')}
      </Txt>
      {onRetry && <Button size="sm" label={$t('重试')} onPress={onRetry} />}
    </View>
  );
}

/** Failure callout: never shown as an empty state; retry stays in place. */
export function ErrorState({ title, message, onRetry }: { title?: string; message: string; onRetry?: () => void }) {
  const { colors, metrics } = useTheme();
  return (
    <View accessibilityRole="alert" style={{ margin: 16, padding: 14, borderRadius: metrics.radius.md, borderWidth: 1, borderColor: colors.stFailedBorder, backgroundColor: colors.stFailedBg, flexDirection: 'row', gap: 10 }}>
      <CircleAlert size={18} color={colors.stFailed} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 4 }}>
        <Txt weight="semibold">{title || $t('加载失败')}</Txt>
        <Txt variant="small" tone="secondary" selectable>{message}</Txt>
        {onRetry ? <View style={{ marginTop: 6, flexDirection: 'row' }}><Button size="sm" label={$t('重试')} onPress={onRetry} /></View> : null}
      </View>
    </View>
  );
}

/** Short inline notice inside forms and composers. */
export function Notice({ text, tone = 'neutral' }: { text: string; tone?: 'neutral' | 'attention' | 'failed' }) {
  const { colors, metrics } = useTheme();
  const palette = tone === 'attention' ? { bg: colors.stAttentionBg, border: colors.stAttentionBorder, text: colors.stAttention }
    : tone === 'failed' ? { bg: colors.stFailedBg, border: colors.stFailedBorder, text: colors.stFailed }
      : { bg: colors.bgSubtle, border: colors.borderSubtle, text: colors.textSecondary };
  return (
    <View style={{ padding: 10, borderRadius: metrics.radius.sm, backgroundColor: palette.bg, borderWidth: 1, borderColor: palette.border }}>
      <Txt variant="small" color={palette.text}>{text}</Txt>
    </View>
  );
}
