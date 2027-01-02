// Graphite theme for the phone: semantic colors generated from web/tokens.css,
// phone type scale and touch metrics. Appearance follows the saved preference.
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, AppState, Appearance, Platform, useColorScheme } from 'react-native';

import { startupPreferences } from '@/i18n/bootstrap';
import { $t, applyLanguage, useLocale, type LanguagePreference } from '@/i18n';
import { refreshProjectionLabels } from '@shared/console-projections.mjs';
import { defaultPreferences, type Preferences, workspaceStore } from '@/workspace/store';
import { darkColors, lightColors, metrics, typeScale } from './tokens.generated';

/** Monospaced family for code, terminals and diffs (Menlo ships only on iOS). */
export const monoFont = Platform.select({ ios: 'Menlo', default: 'monospace' });

export type Colors = { [K in keyof typeof lightColors]: string };
export type Scheme = 'light' | 'dark';

// The Ask User form and task actions share one warm surface in both themes.
export function taskCardStyle(scheme: Scheme) {
  return {
    borderRadius: 10, borderWidth: 1,
    borderColor: scheme === 'dark' ? '#594331' : '#f1d7b9',
    backgroundColor: scheme === 'dark' ? '#241e19' : '#fffbf6',
  };
}

export type Theme = { locale: string; scheme: Scheme; colors: Colors; type: typeof typeScale; metrics: typeof metrics };
type PreferencesContextValue = {
  preferences: Preferences;
  setTheme(theme: Preferences['theme']): Promise<void>;
  setLanguage(language: LanguagePreference): Promise<void>;
};

const ThemeContext = createContext<Theme | null>(null);
const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<Preferences>(startupPreferences ?? defaultPreferences);
  const system = useColorScheme();
  const locale = useLocale();

  const apply = useCallback((next: Preferences) => {
    applyLanguage(next.language);
    refreshProjectionLabels();
    Appearance.setColorScheme(next.theme === 'system' ? 'unspecified' : next.theme);
    setPreferences(next);
  }, []);

  useEffect(() => {
    function restore() {
      try { apply(workspaceStore.preferences()); }
      catch { /* Keep the current selection until the keychain is available. */ }
    }
    restore();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') restore(); });
    return () => sub.remove();
  }, [apply]);

  const save = useCallback(async (change: Partial<Preferences>) => {
    try { apply(workspaceStore.updatePreferences(change)); }
    catch { Alert.alert($t('保存失败，已恢复原设置；请重新选择。')); }
  }, [apply]);
  const setTheme = useCallback((theme: Preferences['theme']) => save({theme}), [save]);
  const setLanguage = useCallback((language: LanguagePreference) => save({language}), [save]);

  const scheme: Scheme = preferences.theme === 'system' ? (system === 'dark' ? 'dark' : 'light') : preferences.theme;
  const theme = useMemo<Theme>(
    () => ({ locale, scheme, colors: scheme === 'dark' ? darkColors : lightColors, type: typeScale, metrics }),
    [locale, scheme],
  );
  const preferencesValue = useMemo(() => ({ preferences, setTheme, setLanguage }), [preferences, setTheme, setLanguage]);
  return (
    <PreferencesContext value={preferencesValue}>
      <ThemeContext value={theme}>{children}</ThemeContext>
    </PreferencesContext>
  );
}

export function useTheme(): Theme {
  const theme = use(ThemeContext);
  if (!theme) throw new Error('ThemeProvider missing');
  return theme;
}

export function usePreferences(): PreferencesContextValue {
  const value = use(PreferencesContext);
  if (!value) throw new Error('ThemeProvider missing');
  return value;
}

/** Identity colors for avatars (never status), chosen from the stored color or a stable id hash. */
const identityKeys = ['avViolet', 'avCyan', 'avBlue', 'avOrange', 'avGreen'] as const;
export function identityColor(colors: Colors, color?: string | null, id?: string | null): string {
  const named: Record<string, string> = {
    violet: colors.avViolet, cyan: colors.avCyan, blue: colors.avBlue, orange: colors.avOrange, amber: colors.avOrange, green: colors.avGreen, system: colors.avSystem,
  };
  if (color && named[color]) return named[color];
  let hash = 0;
  for (const char of id || '') hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return id ? colors[identityKeys[hash % identityKeys.length]] : colors.avSystem;
}
