// Header icon buttons for native navigation bars (accent tint, 44pt targets).
import { router } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { $t } from '@/i18n';
import { ChevronLeft, type LucideIcon } from 'lucide-react-native';
import { Platform, Pressable, View } from 'react-native';

import { useTheme } from '@/theme';

export function HeaderButton({ icon: Icon, label, onPress, disabled, compact, titleOverlap = 0 }: { titleOverlap?: number; compact?: boolean; icon: LucideIcon; label: string; onPress: () => void; disabled?: boolean }) {
  const { colors } = useTheme();
  const isBack = Icon === ChevronLeft;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled} hitSlop={8}
      style={({ pressed }) => ({ marginEnd: -titleOverlap, width: isBack ? 44 : compact ? 32 : 36, height: isBack || compact ? 44 : 36, alignItems: isBack ? 'flex-start' : 'center', justifyContent: 'center', opacity: disabled ? 0.4 : pressed ? 0.5 : 1 })}>
      {/* The chevron path begins at x=9 in its 24-unit canvas. Align the visible
          stroke with the native toolbar inset while keeping the full hit target. */}
      <Icon size={22} {...(isBack ? {viewBox:'8 0 24 24'} : {})} color={colors.accentText} strokeWidth={1.8} />
    </Pressable>
  );
}

export function HeaderButtons({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>{children}</View>;
}

// iOS 26 draws glass behind native bar items unless the item opts out.
export function plainHeaderItem(element: React.ReactElement) {
  return [{ type: 'custom' as const, element, hidesSharedBackground: true }];
}

// Keep the leading icon to two body-text characters. Android's built-in
// navigation icon reserves an additional toolbar inset before the title.
export function compactLeadingOptions(icon: LucideIcon = ChevronLeft, label = $t('后退')) {
  const element = <HeaderButton icon={icon} label={label} compact onPress={() => router.back()} />;
  return Platform.OS === 'ios'
    ? { unstable_headerLeftItems: ({ canGoBack }: { canGoBack?: boolean }) => canGoBack ? plainHeaderItem(element) : [] }
    : { headerBackVisible: false, headerLeft: ({ canGoBack }: { canGoBack?: boolean }) => canGoBack ? element : null };
}

// Keep the title beside the chevron even when iOS would center a short title.
// Let the non-interactive title use the trailing space inside the 44pt back target.
export function leadingTitleOptions(title: React.ReactElement) {
  const leading = ({ canGoBack }: { canGoBack?: boolean }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {canGoBack && <HeaderButton icon={ChevronLeft} label={$t('后退')} onPress={() => router.back()} titleOverlap={16} />}
      {title}
    </View>
  );
  return Platform.OS === 'ios'
    ? { headerTitle: '', unstable_headerLeftItems: (props: { canGoBack?: boolean }) => plainHeaderItem(leading(props)) }
    : { headerTitle: '', headerBackVisible: false, headerLeft: leading };
}

/**
 * Trailing header actions on both platforms: iOS renders only `unstable_headerRightItems`
 * (bar items without glass), Android renders only `headerRight` (toolbar views).
 */
export function headerRightOptions(element: React.ReactElement | null) {
  return Platform.OS === 'ios'
    ? { unstable_headerRightItems: () => element ? plainHeaderItem(element) : [] }
    : { headerRight: () => element };
}

/** Leading header action (cancel) that replaces the back button on both platforms. */
export function headerLeftOptions(element: React.ReactElement) {
  return Platform.OS === 'ios'
    ? { unstable_headerLeftItems: () => plainHeaderItem(element) }
    : { headerLeft: () => element };
}

// The native iOS title already includes the gap above tab content.
export const tabHeaderGap = Platform.OS === 'ios' ? 0 : 6;

/**
 * Top padding for non-scrolling pages under a native header: iOS draws them beneath its
 * translucent bar, while Android already lays the page out below the toolbar.
 */
export function useContentTopInset(): number {
  const headerHeight = useHeaderHeight();
  return Platform.OS === 'ios' ? headerHeight : 0;
}
