// Dynamic Expo config. Push notifications are optional so a build without an
// APNs/Firebase provisioning profile (e.g. a personal Apple team, which cannot
// add the Push Notifications capability) still compiles, signs and runs.
//
// BATON_MOBILE_PUSH=1 keeps the expo-notifications remote-notification
// entitlement (iOS aps-environment) and enables Android push. Unset, both are
// off: no aps-environment is injected, and the app degrades to "push not
// configured in this build" instead of failing to sign or register.
import type { ConfigContext, ExpoConfig } from 'expo/config';

type PluginEntry = string | [string, Record<string, unknown>?];

const pushEnabled = process.env.BATON_MOBILE_PUSH === '1';

export default ({ config }: ConfigContext): ExpoConfig => {
  const plugins: PluginEntry[] = ((config.plugins ?? []) as PluginEntry[]).map((entry) => {
    const name = Array.isArray(entry) ? entry[0] : entry;
    if (name !== 'expo-notifications') return entry;
    const options = Array.isArray(entry) ? { ...(entry[1] ?? {}) } : {};
    return ['expo-notifications', { ...options, enableRemoteNotifications: pushEnabled }];
  });
  return {
    ...config,
    name: config.name ?? 'Baton',
    slug: config.slug ?? 'baton-mobile',
    extra: { ...config.extra, androidPush: pushEnabled },
    plugins,
  } as ExpoConfig;
};
